import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { StatusCategory, TaskApprovalStatus } from '@prisma/client';
import { randomUUID } from 'crypto';
import { IAuditWriter, INotificationPublisher } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { GateSkipResponseDto, SkipGateDto } from './dto/gate-skips.dto';
import { GATE_SKIPPED_EVENT, GatesService } from './gates.service';
import {
  checkIdempotencyKey,
  lostRace,
  replayStored,
  requestHashOf,
  storeResponse,
} from './idempotency';
import { conflict } from './task-concurrency';

const SKIP_ENDPOINT = 'POST /tasks/{id}/gate-skips';

const CLOSED: ReadonlySet<StatusCategory> = new Set([
  StatusCategory.DONE,
  StatusCategory.CLOSED,
]);

/**
 * Skipping a required gate (PR 7.4; PRD FR-4.5; matrix T-17, T-18). A skip is
 * recorded only as an activity event, which is never changed or deleted, and
 * the gates read it: it never moves the task itself.
 */
@Injectable()
export class GateSkipsService {
  private readonly logger = new Logger(GateSkipsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly gates: GatesService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
    @Inject(CONTRACTS_TOKENS.NOTIFICATION_PUBLISHER)
    private readonly notifications: INotificationPublisher,
  ) {}

  async skip(
    user: AuthenticatedUser,
    taskId: string,
    dto: SkipGateDto,
    { idempotencyKey, sourceIp }: { idempotencyKey?: string; sourceIp?: string } = {},
  ): Promise<GateSkipResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    const task = await this.prisma.task.findFirst({
      where: { id: taskId, deletedAt: null, project: { deletedAt: null } },
      include: { status: true },
    });
    if (!task) throw new NotFoundException('Task not found');
    await this.access.assertCan(user, task.projectId, 'workflow.gate.skip');

    const reason = dto.reason?.trim();
    if (!reason) throw new UnprocessableEntityException('Skipping a gate needs a reason');

    // Permission comes first, so a repeat is refused once access is lost. A
    // repeat with the same key and details returns the first skip, with no
    // second event, audit entry or notice.
    const requestHash = requestHashOf([taskId, dto.gate, reason]);
    const replay = (key: string) =>
      replayStored<GateSkipResponseDto>(
        this.prisma,
        user.userId,
        SKIP_ENDPOINT,
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }

    let result: GateSkipResponseDto;
    try {
      result = await this.prisma.$transaction(async (tx) => {
        // Locks the task row, so a transition or approval request on the same
        // task waits for this skip and sees it.
        await tx.$queryRaw`SELECT id FROM tasks WHERE id = ${taskId}::uuid FOR UPDATE`;
        const current = await tx.task.findUniqueOrThrow({
          where: { id: taskId },
          include: { status: true },
        });
        if (CLOSED.has(current.status.category)) {
          throw conflict(
            'task_closed',
            'A finished or cancelled task has no gates to skip',
          );
        }
        const gate = await this.gates.gateFor(current, tx);
        const required = {
          QA: gate.requiresQa,
          REVIEW: gate.requiresReview,
          APPROVAL: gate.requiresApproval,
        }[dto.gate];
        if (!required) {
          throw conflict(
            'gate_not_required',
            `This task does not need the ${dto.gate} gate`,
          );
        }
        if (dto.gate === 'APPROVAL') {
          const pending = await tx.taskApprovalRequest.count({
            where: { taskId, status: TaskApprovalStatus.PENDING },
          });
          if (pending > 0) {
            throw conflict(
              'approval_pending',
              'Cancel the pending approval request before skipping the approval gate',
            );
          }
        }
        const event = await tx.activityEvent.create({
          data: {
            orgId: current.orgId,
            entityType: 'task',
            entityId: taskId,
            actorId: user.userId,
            eventType: GATE_SKIPPED_EVENT,
            metadata: { gate: dto.gate, reason, statusId: current.statusId },
          },
        });
        const response: GateSkipResponseDto = {
          id: event.id.toString(),
          taskId,
          gate: dto.gate,
          reason,
          skippedBy: user.userId,
          skippedAt: event.createdAt.toISOString(),
        };
        if (idempotencyKey) {
          await storeResponse(
            tx,
            user.userId,
            SKIP_ENDPOINT,
            idempotencyKey,
            requestHash,
            response,
          );
        }
        return response;
      });
    } catch (err) {
      // The same request arrived twice at once and the other copy won.
      if (idempotencyKey && lostRace(err)) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }
      throw err;
    }

    try {
      await this.auditWriter.write({
        actorId: user.userId,
        actionType: 'GATE_SKIPPED',
        affectedEntity: 'tasks',
        affectedRecordId: taskId,
        previousValue: null,
        newValue: { gate: dto.gate, reason, activityEventId: result.id },
        sourceIp,
        sessionId: user.sessionId,
        result: 'SUCCESS',
        correlationId: randomUUID(),
      });
    } catch (err) {
      this.logger.error(
        `Audit write failed for gate skip on task ${taskId}`,
        err instanceof Error ? err.stack : String(err),
      );
    }

    // The people doing and reviewing the work are told; never the actor.
    const recipients = new Set(
      [task.assigneeId, task.reviewerId, task.createdBy].filter(
        (id): id is string => !!id && id !== user.userId,
      ),
    );
    for (const recipientUserId of recipients) {
      try {
        await this.notifications.publish({
          recipientUserId,
          category: 'PROJECT_UPDATE',
          title: 'A gate was skipped',
          message: `The ${dto.gate} gate of "${task.title}" was skipped: ${reason}`,
          referenceEntity: 'tasks',
          referenceId: taskId,
        });
      } catch (err) {
        this.logger.error(
          `Notification failed for gate skip on task ${taskId}`,
          err instanceof Error ? err.stack : String(err),
        );
      }
    }
    return result;
  }
}
