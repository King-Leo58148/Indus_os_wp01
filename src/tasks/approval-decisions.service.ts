import {
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  Prisma,
  StatusCategory,
  TaskApprovalOutcome,
  TaskApprovalStatus,
} from '@prisma/client';
import { randomUUID } from 'crypto';
import { IAuditWriter, INotificationPublisher } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { toApproval } from './approval.mapper';
import { ApprovalResponseDto, DecideApprovalDto } from './dto/approvals.dto';
import { conflict, staleVersion } from './task-concurrency';
import {
  checkIdempotencyKey,
  lostRace,
  replayStored,
  requestHashOf,
  storeResponse,
} from './idempotency';

export interface DecideOptions {
  idempotencyKey?: string;
  sourceIp?: string;
}

const DECIDE_ENDPOINT = 'POST /approvals/{id}/decisions';

/**
 * What a decision does to a task that is waiting in the approval status: a
 * rejection cancels it and a request for changes sends it back to work
 * (temporary defaults, N4). An approval leaves it where it is: the gate on Done
 * comes in PR 7.3. A task that is not waiting for approval (a request made on
 * demand) is not moved.
 */
type TaskMove = { statusId: string; name: string; cancel: boolean };

/** Records decisions on approval requests. They are only ever added. */
@Injectable()
export class ApprovalDecisionsService {
  private readonly logger = new Logger(ApprovalDecisionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
    @Inject(CONTRACTS_TOKENS.NOTIFICATION_PUBLISHER)
    private readonly notifications: INotificationPublisher,
  ) {}

  async decide(
    user: AuthenticatedUser,
    id: string,
    dto: DecideApprovalDto,
    { idempotencyKey, sourceIp }: DecideOptions = {},
  ): Promise<ApprovalResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    const approval = await this.prisma.taskApprovalRequest.findFirst({
      where: { id, task: { deletedAt: null, project: { deletedAt: null } } },
      include: { task: { include: { status: true } } },
    });
    if (!approval) {
      throw new NotFoundException('Approval not found');
    }
    const { task } = approval;

    const access = await this.access.resolve(user, task.projectId);
    if (!access.isAdmin && !access.permissions.has('approval.decide')) {
      throw new ForbiddenException('Missing approval.decide in this project');
    }
    // Matrix O-8 (T-14): whoever requested an approval can never decide it, an
    // admin included. The org setting that would allow it (Q7) is not built.
    if (approval.requestedBy === user.userId) {
      throw new ForbiddenException(
        'The person who requested an approval cannot decide it',
      );
    }
    // Matrix C2 (T-12, T-15): only the named approver, or an admin as an
    // audited override.
    const override = approval.approverId !== user.userId;
    if (override && !access.isAdmin) {
      throw new ForbiddenException('Only the named approver can decide this approval');
    }

    const comment = dto.comment?.trim() || undefined;
    if (dto.decision !== TaskApprovalOutcome.APPROVED && !comment) {
      throw new UnprocessableEntityException(
        'A rejection or a request for changes needs a comment',
      );
    }
    // Permission comes first, so a repeat is refused once access is lost.
    const requestHash = requestHashOf([id, dto.decision, comment ?? null]);
    const replay = (key: string) =>
      replayStored<ApprovalResponseDto>(
        this.prisma,
        user.userId,
        DECIDE_ENDPOINT,
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }
    if (approval.status !== TaskApprovalStatus.PENDING) throw this.notPending();

    const move = await this.planMove(approval, dto.decision);

    let updated: ApprovalResponseDto;
    try {
      updated = await this.prisma.$transaction(async (tx) => {
        // The status is checked again in the write: two decisions cannot both win.
        const changed = await tx.taskApprovalRequest.updateMany({
          where: { id, status: TaskApprovalStatus.PENDING },
          data: { status: dto.decision, updatedAt: new Date() },
        });
        if (changed.count !== 1) throw this.notPending();
        const decision = await tx.taskApprovalDecision.create({
          data: {
            approvalId: id,
            decidedBy: user.userId,
            decision: dto.decision,
            comment,
          },
        });
        await tx.activityEvent.create({
          data: {
            orgId: task.orgId,
            entityType: 'task',
            entityId: task.id,
            actorId: user.userId,
            eventType: 'task.approval_decided',
            beforeJson: { status: approval.status },
            afterJson: { status: dto.decision, decisionId: decision.id },
            metadata: {
              approvalId: id,
              decision: dto.decision,
              override,
              comment: comment ?? null,
            },
          },
        });
        if (move) await this.moveTask(tx, approval, move, user.userId, comment);
        const row = await tx.taskApprovalRequest.findUniqueOrThrow({
          where: { id },
          include: { decisions: { orderBy: [{ decidedAt: 'asc' }, { id: 'asc' }] } },
        });
        const response = toApproval(row);
        if (idempotencyKey) {
          await storeResponse(
            tx,
            user.userId,
            DECIDE_ENDPOINT,
            idempotencyKey,
            requestHash,
            response,
          );
        }
        return response;
      });
    } catch (err) {
      // The same request arrived twice at once and the other copy won.
      if (idempotencyKey && lostRace(err, 'approval_not_pending')) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }
      throw err;
    }

    await this.audit(
      user,
      override ? 'APPROVAL_DECIDED_OVERRIDE' : 'APPROVAL_DECIDED',
      id,
      {
        previous: { status: approval.status },
        next: { status: dto.decision, comment: comment ?? null, override },
        sourceIp,
      },
    );
    if (approval.requestedBy !== user.userId) {
      await this.notify(approval.requestedBy, id, {
        title: 'Your approval request was decided',
        message: `"${task.title}": ${dto.decision.toLowerCase().replace('_', ' ')}.`,
      });
    }
    return updated;
  }

  private async planMove(
    approval: Prisma.TaskApprovalRequestGetPayload<{
      include: { task: { include: { status: true } } };
    }>,
    decision: TaskApprovalOutcome,
  ): Promise<TaskMove | null> {
    const { status } = approval.task;
    if (decision === TaskApprovalOutcome.APPROVED || !status.isApproval) return null;

    const others = await this.prisma.status.findMany({
      where: { workflowId: status.workflowId },
      orderBy: { position: 'asc' },
    });
    if (decision === TaskApprovalOutcome.REJECTED) {
      const closed = others.find((s) => s.category === StatusCategory.CLOSED);
      if (!closed) {
        throw conflict('transition_not_allowed', 'This workflow has no cancelled status');
      }
      return { statusId: closed.id, name: closed.name, cancel: true };
    }
    // Back to work: the status named In Progress, or else the first plain active one.
    const working =
      others.find((s) => s.name === 'In Progress') ??
      others.find(
        (s) =>
          s.category === StatusCategory.ACTIVE && !s.isReview && !s.isQa && !s.isApproval,
      );
    if (!working) {
      throw conflict(
        'transition_not_allowed',
        'This workflow has no status to send the task back to',
      );
    }
    return { statusId: working.id, name: working.name, cancel: false };
  }

  private async moveTask(
    tx: Prisma.TransactionClient,
    approval: Prisma.TaskApprovalRequestGetPayload<{
      include: { task: { include: { status: true } } };
    }>,
    move: TaskMove,
    actorId: string,
    comment: string | undefined,
  ): Promise<void> {
    const { task } = approval;
    // The version is checked again in the write itself, so a task edited in the
    // meantime stops the decision instead of being overwritten.
    const moved = await tx.task.updateMany({
      where: { id: task.id, version: task.version, deletedAt: null },
      data: {
        statusId: move.statusId,
        version: { increment: 1 },
        ...(move.cancel && {
          cancelledAt: new Date(),
          cancelReason: `Approval rejected: ${comment}`,
        }),
      },
    });
    if (moved.count !== 1) throw staleVersion();
    await tx.activityEvent.create({
      data: {
        orgId: task.orgId,
        entityType: 'task',
        entityId: task.id,
        actorId,
        eventType: move.cancel ? 'task.cancelled' : 'task.status_changed',
        beforeJson: {
          statusId: task.status.id,
          status: task.status.name,
          version: task.version,
        },
        afterJson: {
          statusId: move.statusId,
          status: move.name,
          version: task.version + 1,
        },
        metadata: {
          via: move.cancel ? 'approval_rejected' : 'approval_changes_requested',
          approvalId: approval.id,
          reason: move.cancel ? (comment ?? null) : null,
        },
      },
    });
  }

  private notPending() {
    return conflict(
      'approval_not_pending',
      'This approval request is already decided or cancelled and cannot change',
    );
  }

  // The audit writer cannot join the transaction; the decision is saved by now,
  // so a failure is logged rather than reported as a failed request.
  private async audit(
    user: AuthenticatedUser,
    actionType: string,
    id: string,
    details: {
      previous: Record<string, unknown>;
      next: Record<string, unknown>;
      sourceIp?: string;
    },
  ): Promise<void> {
    try {
      await this.auditWriter.write({
        actorId: user.userId,
        actionType,
        affectedEntity: 'approvals',
        affectedRecordId: id,
        previousValue: details.previous,
        newValue: details.next,
        sourceIp: details.sourceIp,
        sessionId: user.sessionId,
        result: 'SUCCESS',
        correlationId: randomUUID(),
      });
    } catch (err) {
      this.logger.error(
        `Audit write failed for approval ${id} (${actionType})`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }

  private async notify(
    recipientUserId: string,
    approvalId: string,
    notice: { title: string; message: string },
  ): Promise<void> {
    try {
      await this.notifications.publish({
        recipientUserId,
        category: 'PROJECT_UPDATE',
        title: notice.title,
        message: notice.message,
        referenceEntity: 'approvals',
        referenceId: approvalId,
      });
    } catch (err) {
      this.logger.error(
        `Notification failed for approval ${approvalId}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }
}
