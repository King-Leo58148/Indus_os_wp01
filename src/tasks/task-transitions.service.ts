import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  Prisma,
  Status,
  StatusCategory,
  TaskApprovalStatus,
  TransitionKind,
} from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { DomainEventName, IAuditWriter, IEventBus } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { ALL_PERMISSIONS, ProjectPermission } from '../projects/project-permissions';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { ReasonDto, TaskResponseDto, TransitionTaskDto } from './dto/tasks.dto';
import { conflict, parseIfMatch, staleVersion } from './task-concurrency';
import { toResponse } from './task.mapper';

const MAX_KEY_LENGTH = 100;

// What differs between the three routes that change a task's status.
const ROUTES = {
  [TransitionKind.TRANSITION]: {
    permission: 'task.status.change',
    endpoint: 'POST /tasks/{id}/transitions',
    event: 'task.status_changed',
    action: 'TASK_STATUS_CHANGED',
  },
  [TransitionKind.CANCEL]: {
    permission: 'task.cancel',
    endpoint: 'POST /tasks/{id}/cancel',
    event: 'task.cancelled',
    action: 'TASK_CANCELLED',
  },
  [TransitionKind.REOPEN]: {
    permission: 'task.reopen',
    endpoint: 'POST /tasks/{id}/reopen',
    event: 'task.reopened',
    action: 'TASK_REOPENED',
  },
} as const satisfies Record<
  TransitionKind,
  { permission: ProjectPermission; endpoint: string; event: string; action: string }
>;

type TransitionRuleRow = {
  id: string;
  requiresReason: boolean;
  requiredPermission: string | null;
};

export interface TransitionOptions {
  /** The raw If-Match header: the task version the caller last read. */
  ifMatch?: string;
  idempotencyKey?: string;
  sourceIp?: string;
}

/**
 * Moves a task between statuses. The workflow's transition rules say which moves
 * exist; gates say when a move is refused even though a rule allows it.
 */
@Injectable()
export class TaskTransitionsService {
  private readonly logger = new Logger(TaskTransitionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
    @Inject(CONTRACTS_TOKENS.EVENT_BUS)
    private readonly eventBus: IEventBus,
  ) {}

  /** Moves a task to the status asked for, if a transition rule allows it. */
  transition(
    user: AuthenticatedUser,
    taskId: string,
    dto: TransitionTaskDto,
    options: TransitionOptions = {},
  ): Promise<TaskResponseDto> {
    return this.run(TransitionKind.TRANSITION, user, taskId, dto, options);
  }

  /** Cancels a task. The rules say where it ends up; a reason is needed. */
  cancel(
    user: AuthenticatedUser,
    taskId: string,
    dto: ReasonDto,
    options: TransitionOptions = {},
  ): Promise<TaskResponseDto> {
    return this.run(TransitionKind.CANCEL, user, taskId, dto, options);
  }

  /** Reopens a completed or cancelled task. The rules say where it goes. */
  reopen(
    user: AuthenticatedUser,
    taskId: string,
    dto: ReasonDto,
    options: TransitionOptions = {},
  ): Promise<TaskResponseDto> {
    return this.run(TransitionKind.REOPEN, user, taskId, dto, options);
  }

  private async run(
    kind: TransitionKind,
    user: AuthenticatedUser,
    taskId: string,
    dto: { statusId?: string; reason?: string },
    { ifMatch, idempotencyKey, sourceIp }: TransitionOptions,
  ): Promise<TaskResponseDto> {
    const route = ROUTES[kind];
    if (
      idempotencyKey !== undefined &&
      (idempotencyKey.length === 0 || idempotencyKey.length > MAX_KEY_LENGTH)
    ) {
      throw new BadRequestException(
        `Idempotency-Key must be 1 to ${MAX_KEY_LENGTH} characters`,
      );
    }

    const task = await this.prisma.task.findFirst({
      where: { id: taskId, deletedAt: null },
      include: { status: true },
    });
    if (!task) {
      throw new NotFoundException('Task not found');
    }
    // Permission comes first, so a repeat is refused once access is lost.
    await this.access.assertCan(user, task.projectId, route.permission);

    // Condition C1: a member (not a lead) may only cancel or reopen their own
    // work, that is a task they created or are assigned to.
    if (kind !== TransitionKind.TRANSITION) {
      const own = task.createdBy === user.userId || task.assigneeId === user.userId;
      if (!own && !(await this.access.isLead(user, task.projectId))) {
        throw new ForbiddenException(
          'Members may only cancel or reopen tasks they created or are assigned to',
        );
      }
    }

    const version = parseIfMatch(ifMatch);
    const reason = dto.reason?.trim() || undefined;
    const requestHash = createHash('sha256')
      .update(JSON.stringify([taskId, dto.statusId ?? null, reason ?? null, version]))
      .digest('hex');
    if (idempotencyKey) {
      const earlier = await this.replay(
        route.endpoint,
        user.userId,
        idempotencyKey,
        requestHash,
      );
      if (earlier) return earlier;
    }

    if (task.version !== version) {
      throw staleVersion(task.version);
    }

    const { rule, target } = await this.findRule(kind, task, dto.statusId);
    if (!rule || !target) {
      throw conflict(
        'transition_not_allowed',
        kind === TransitionKind.TRANSITION
          ? `A task cannot move from ${task.status.name} to ${(target ?? { name: 'that status' }).name}`
          : `A task in ${task.status.name} cannot be ${kind === TransitionKind.CANCEL ? 'cancelled' : 'reopened'}`,
      );
    }
    if (
      rule.requiredPermission &&
      rule.requiredPermission !== route.permission &&
      ALL_PERMISSIONS.has(rule.requiredPermission)
    ) {
      await this.access.assertCan(
        user,
        task.projectId,
        rule.requiredPermission as ProjectPermission,
      );
    }
    if (rule.requiresReason && !reason) {
      throw new UnprocessableEntityException(
        kind === TransitionKind.TRANSITION
          ? `Moving a task from ${task.status.name} to ${target.name} needs a reason`
          : `${kind === TransitionKind.CANCEL ? 'Cancelling' : 'Reopening'} a task needs a reason`,
      );
    }

    // Completing a task needs an approved approval request (PR 7.3). The rule is
    // the same for every task type until Q19 says which types need which gate.
    // Only a task waiting in the approval status can be completed; the approval
    // itself is checked again inside the write.
    const completing = target.category === StatusCategory.DONE;
    if (completing && !task.status.isApproval) {
      throw conflict(
        'approval_required',
        'The task needs an approved approval request before it can be completed',
      );
    }

    let updated: TaskResponseDto;
    try {
      updated = await this.apply({
        kind,
        user,
        taskId,
        orgId: task.orgId,
        version,
        from: task.status,
        to: target,
        completing,
        ruleId: rule.id,
        reason,
        idempotency: idempotencyKey ? { key: idempotencyKey, requestHash } : undefined,
      });
    } catch (err) {
      // The same request arrived twice at once and the other copy won.
      const lostRace =
        (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') ||
        (err instanceof ConflictException &&
          (err.getResponse() as { error?: string }).error === 'version_conflict');
      if (idempotencyKey && lostRace) {
        const earlier = await this.replay(
          route.endpoint,
          user.userId,
          idempotencyKey,
          requestHash,
        );
        if (earlier) return earlier;
      }
      throw err;
    }

    await this.audit(kind, user, updated, task.status, reason, sourceIp);
    if (kind === TransitionKind.CANCEL || kind === TransitionKind.REOPEN) {
      await this.notify(kind, user, task.orgId, updated.id);
    }
    return updated;
  }

  /**
   * The rule for this move and where it leads. A transition names its target; a
   * cancel or reopen takes it from the rule for the task's current status.
   */
  private async findRule(
    kind: TransitionKind,
    task: { statusId: string; status: { workflowId: string } },
    statusId?: string,
  ): Promise<{ rule: TransitionRuleRow | null; target: Status | null }> {
    const workflowId = task.status.workflowId;
    if (kind === TransitionKind.TRANSITION) {
      const target = await this.prisma.status.findUnique({ where: { id: statusId } });
      if (!target || target.workflowId !== workflowId) {
        throw new BadRequestException("The status is not in this task's workflow");
      }
      const rule = await this.prisma.transitionRule.findFirst({
        where: { workflowId, fromStatusId: task.statusId, toStatusId: target.id, kind },
      });
      return { rule, target };
    }
    // If a workflow is edited to hold two, the oldest rule wins.
    const rule = await this.prisma.transitionRule.findFirst({
      where: { workflowId, fromStatusId: task.statusId, kind },
      include: { toStatus: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return { rule, target: rule?.toStatus ?? null };
  }

  /** The status, its history and the reply to repeat are saved together or not at all. */
  private apply(input: {
    kind: TransitionKind;
    user: AuthenticatedUser;
    taskId: string;
    orgId: string;
    version: number;
    from: { id: string; name: string };
    to: { id: string; name: string };
    completing?: boolean;
    ruleId: string;
    reason?: string;
    idempotency?: { key: string; requestHash: string };
  }): Promise<TaskResponseDto> {
    const {
      kind,
      user,
      taskId,
      orgId,
      version,
      from,
      to,
      completing,
      ruleId,
      reason,
      idempotency,
    } = input;
    const route = ROUTES[kind];
    return this.prisma.$transaction(async (tx) => {
      // The version is checked again in the write itself, so two changes made
      // from the same version cannot both succeed.
      const changed = await tx.task.updateMany({
        where: { id: taskId, version, deletedAt: null },
        data: {
          statusId: to.id,
          version: { increment: 1 },
          ...(completing && { completedAt: new Date() }),
          ...(kind === TransitionKind.CANCEL && {
            cancelledAt: new Date(),
            cancelReason: reason,
          }),
          ...(kind === TransitionKind.REOPEN && {
            completedAt: null,
            cancelledAt: null,
            cancelReason: null,
            reopenCount: { increment: 1 },
          }),
        },
      });
      if (changed.count !== 1) {
        throw staleVersion();
      }
      if (completing) {
        // The write above holds the task row, and a new request locks it too,
        // so the latest request cannot change under this check. A rejected,
        // cancelled or pending latest request, or none, stops the completion
        // and the whole transaction is rolled back.
        const latest = await tx.taskApprovalRequest.findFirst({
          where: { taskId },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        });
        if (latest?.status !== TaskApprovalStatus.APPROVED) {
          throw conflict(
            'approval_required',
            'The task needs an approved approval request before it can be completed',
          );
        }
      }
      const task = await tx.task.findUniqueOrThrow({
        where: { id: taskId },
        include: { status: true },
      });
      const response = toResponse(task);

      await tx.activityEvent.create({
        data: {
          orgId,
          entityType: 'task',
          entityId: taskId,
          actorId: user.userId,
          eventType: route.event,
          beforeJson: { statusId: from.id, status: from.name, version },
          afterJson: { statusId: to.id, status: to.name, version: task.version },
          metadata: { ruleId, reason: reason ?? null },
        },
      });

      if (idempotency) {
        await tx.idempotencyKey.create({
          data: {
            userId: user.userId,
            endpoint: route.endpoint,
            key: idempotency.key,
            requestHash: idempotency.requestHash,
            responseBody: response as unknown as Prisma.InputJsonObject,
          },
        });
      }
      return response;
    });
  }

  private async replay(
    endpoint: string,
    userId: string,
    key: string,
    requestHash: string,
  ): Promise<TaskResponseDto | null> {
    const stored = await this.prisma.idempotencyKey.findUnique({
      where: {
        userId_endpoint_key: { userId, endpoint, key },
      },
    });
    if (!stored) return null;
    if (stored.requestHash !== requestHash) {
      throw new ConflictException(
        'This Idempotency-Key was already used with different details',
      );
    }
    return stored.responseBody as unknown as TaskResponseDto;
  }

  // The audit writer cannot join the transaction. The status already changed by
  // now, so a failure here is logged rather than reported as a failed request.
  private async audit(
    kind: TransitionKind,
    user: AuthenticatedUser,
    task: TaskResponseDto,
    from: { id: string; name: string },
    reason: string | undefined,
    sourceIp?: string,
  ): Promise<void> {
    try {
      await this.auditWriter.write({
        actorId: user.userId,
        actionType: ROUTES[kind].action,
        affectedEntity: 'tasks',
        affectedRecordId: task.id,
        previousValue: { statusId: from.id, status: from.name },
        newValue: { statusId: task.status.id, status: task.status.name, reason },
        sourceIp,
        sessionId: user.sessionId,
        result: 'SUCCESS',
        correlationId: randomUUID(),
      });
    } catch (err) {
      this.logger.error(
        `Audit write failed for the ${ROUTES[kind].event} of task ${task.id}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }

  // Best-effort: a notification failure must not undo a status change that
  // already happened, so it's logged rather than thrown.
  private async notify(
    kind: typeof TransitionKind.CANCEL | typeof TransitionKind.REOPEN,
    user: AuthenticatedUser,
    orgId: string,
    taskId: string,
  ): Promise<void> {
    try {
      await this.eventBus.emit({
        eventName: ROUTES[kind].event as DomainEventName,
        recordId: taskId,
        actorId: user.userId,
        timestamp: new Date().toISOString(),
        correlationId: randomUUID(),
        idempotencyKey: randomUUID(),
        orgId,
        schemaVersion: '1.0',
        payload: { taskId },
      });
    } catch (err) {
      this.logger.error(
        `Notification emit failed for ${ROUTES[kind].event} on task ${taskId}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }
}
