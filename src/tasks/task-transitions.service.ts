import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma, StatusCategory, TransitionKind } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { IAuditWriter } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { ALL_PERMISSIONS, ProjectPermission } from '../projects/project-permissions';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { TaskResponseDto, TransitionTaskDto } from './dto/tasks.dto';
import { toResponse } from './task.mapper';

const TRANSITION_ENDPOINT = 'POST /tasks/{id}/transitions';
const MAX_KEY_LENGTH = 100;

export interface TransitionOptions {
  /** The raw If-Match header: the task version the caller last read. */
  ifMatch?: string;
  idempotencyKey?: string;
  sourceIp?: string;
}

const conflict = (error: string, message: string) =>
  new ConflictException({ error, message });

/** The version in an If-Match header: 3, "3" or W/"3". */
export function parseIfMatch(header: string | undefined): number {
  if (header === undefined || header.trim() === '') {
    throw new HttpException(
      {
        error: 'precondition_required',
        message: 'If-Match is required: send the task version you last read',
      },
      HttpStatus.PRECONDITION_REQUIRED,
    );
  }
  const match = /^(?:W\/)?(?:"(\d{1,9})"|(\d{1,9}))$/.exec(header.trim());
  if (!match) {
    throw new BadRequestException('If-Match must be the task version, for example 3');
  }
  return Number(match[1] ?? match[2]);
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
  ) {}

  async transition(
    user: AuthenticatedUser,
    taskId: string,
    dto: TransitionTaskDto,
    { ifMatch, idempotencyKey, sourceIp }: TransitionOptions = {},
  ): Promise<TaskResponseDto> {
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
    await this.access.assertCan(user, task.projectId, 'task.status.change');

    const version = parseIfMatch(ifMatch);
    const reason = dto.reason?.trim() || undefined;
    const requestHash = createHash('sha256')
      .update(JSON.stringify([taskId, dto.statusId, reason ?? null, version]))
      .digest('hex');
    if (idempotencyKey) {
      const earlier = await this.replay(user.userId, idempotencyKey, requestHash);
      if (earlier) return earlier;
    }

    if (task.version !== version) {
      throw this.stale(task.version);
    }

    const target = await this.prisma.status.findUnique({ where: { id: dto.statusId } });
    if (!target || target.workflowId !== task.status.workflowId) {
      throw new BadRequestException("The status is not in this task's workflow");
    }

    const rule = await this.prisma.transitionRule.findFirst({
      where: {
        workflowId: task.status.workflowId,
        fromStatusId: task.statusId,
        toStatusId: target.id,
        kind: TransitionKind.TRANSITION,
      },
    });
    if (!rule) {
      throw conflict(
        'transition_not_allowed',
        `A task cannot move from ${task.status.name} to ${target.name}`,
      );
    }
    if (
      rule.requiredPermission &&
      rule.requiredPermission !== 'task.status.change' &&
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
        `Moving a task from ${task.status.name} to ${target.name} needs a reason`,
      );
    }

    // No approvals exist yet, so nothing can satisfy this gate. It must keep
    // refusing until approvals do (PR 7.3), whatever task type this is.
    if (target.category === StatusCategory.DONE) {
      throw conflict(
        'approval_required',
        'The task needs an approved approval request before it can be completed',
      );
    }

    let updated: TaskResponseDto;
    try {
      updated = await this.apply({
        user,
        taskId,
        orgId: task.orgId,
        version,
        from: task.status,
        to: target,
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
        const earlier = await this.replay(user.userId, idempotencyKey, requestHash);
        if (earlier) return earlier;
      }
      throw err;
    }

    await this.audit(user, updated, task.status, sourceIp);
    return updated;
  }

  /** The status, its history and the reply to repeat are saved together or not at all. */
  private apply(input: {
    user: AuthenticatedUser;
    taskId: string;
    orgId: string;
    version: number;
    from: { id: string; name: string };
    to: { id: string; name: string };
    ruleId: string;
    reason?: string;
    idempotency?: { key: string; requestHash: string };
  }): Promise<TaskResponseDto> {
    const { user, taskId, orgId, version, from, to, ruleId, reason, idempotency } = input;
    return this.prisma.$transaction(async (tx) => {
      // The version is checked again in the write itself, so two changes made
      // from the same version cannot both succeed.
      const changed = await tx.task.updateMany({
        where: { id: taskId, version, deletedAt: null },
        data: { statusId: to.id, version: { increment: 1 } },
      });
      if (changed.count !== 1) {
        throw this.stale();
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
          eventType: 'task.status_changed',
          beforeJson: { statusId: from.id, status: from.name, version },
          afterJson: { statusId: to.id, status: to.name, version: task.version },
          metadata: { ruleId, reason: reason ?? null },
        },
      });

      if (idempotency) {
        await tx.idempotencyKey.create({
          data: {
            userId: user.userId,
            endpoint: TRANSITION_ENDPOINT,
            key: idempotency.key,
            requestHash: idempotency.requestHash,
            responseBody: response as unknown as Prisma.InputJsonObject,
          },
        });
      }
      return response;
    });
  }

  private stale(current?: number) {
    return conflict(
      'version_conflict',
      current === undefined
        ? 'The task changed since you read it. Read it again and retry'
        : `The task is at version ${current}. Read it again and retry`,
    );
  }

  private async replay(
    userId: string,
    key: string,
    requestHash: string,
  ): Promise<TaskResponseDto | null> {
    const stored = await this.prisma.idempotencyKey.findUnique({
      where: {
        userId_endpoint_key: { userId, endpoint: TRANSITION_ENDPOINT, key },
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
    user: AuthenticatedUser,
    task: TaskResponseDto,
    from: { id: string; name: string },
    sourceIp?: string,
  ): Promise<void> {
    try {
      await this.auditWriter.write({
        actorId: user.userId,
        actionType: 'TASK_STATUS_CHANGED',
        affectedEntity: 'tasks',
        affectedRecordId: task.id,
        previousValue: { statusId: from.id, status: from.name },
        newValue: { statusId: task.status.id, status: task.status.name },
        sourceIp,
        sessionId: user.sessionId,
        result: 'SUCCESS',
        correlationId: randomUUID(),
      });
    } catch (err) {
      this.logger.error(
        `Audit write failed for the status change of task ${task.id}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }
}
