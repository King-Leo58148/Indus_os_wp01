import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { StatusCategory } from '@prisma/client';
import { randomUUID } from 'crypto';
import { IAuditWriter, INotificationPublisher } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { ChangeReviewerDto, TaskResponseDto } from './dto/tasks.dto';
import { parseIfMatch, staleVersion } from './task-concurrency';
import { toResponse } from './task.mapper';

export interface ChangeReviewerOptions {
  /** The raw If-Match header: the task version the caller last read. */
  ifMatch?: string;
  sourceIp?: string;
}

/**
 * Changes who reviews a task. The reviewer has a route of its own (matrix O-2)
 * so that every change comes with a reason and a record.
 */
@Injectable()
export class TaskReviewerService {
  private readonly logger = new Logger(TaskReviewerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
    @Inject(CONTRACTS_TOKENS.NOTIFICATION_PUBLISHER)
    private readonly notifications: INotificationPublisher,
  ) {}

  async change(
    user: AuthenticatedUser,
    taskId: string,
    dto: ChangeReviewerDto,
    { ifMatch, sourceIp }: ChangeReviewerOptions = {},
  ): Promise<TaskResponseDto> {
    const task = await this.prisma.task.findFirst({
      where: { id: taskId, deletedAt: null },
      include: { status: true },
    });
    if (!task) {
      throw new NotFoundException('Task not found');
    }

    // Once work has started only task.reviewer.change will do. Before it starts,
    // whoever may edit the task may set its reviewer (temporary default, Q9).
    const access = await this.access.resolve(user, task.projectId);
    const started = task.status.category !== StatusCategory.NOT_STARTED;
    const allowed =
      access.isAdmin ||
      access.permissions.has('task.reviewer.change') ||
      (!started && access.permissions.has('task.update'));
    if (!allowed) {
      throw new ForbiddenException(
        started
          ? 'Changing the reviewer of a task that has started needs task.reviewer.change'
          : 'Missing task.update in this project',
      );
    }

    const version = parseIfMatch(ifMatch);
    if (task.version !== version) {
      throw staleVersion(task.version);
    }

    const reason = dto.reason?.trim();
    if (!reason) {
      throw new UnprocessableEntityException('Changing the reviewer needs a reason');
    }
    if (dto.reviewerId === task.assigneeId) {
      throw new UnprocessableEntityException('The reviewer cannot be the assignee');
    }
    if (dto.reviewerId === task.reviewerId) {
      throw new BadRequestException('That user is already the reviewer');
    }
    const block = await this.access.assignmentBlock(dto.reviewerId, task.projectId);
    if (block === 'NOT_MEMBER') {
      throw new BadRequestException('reviewerId must be a member of the project');
    }
    if (block === 'VIEWER') {
      throw new BadRequestException('reviewerId cannot be a viewer');
    }

    const previous = task.reviewerId;
    const updated = await this.prisma.$transaction(async (tx) => {
      // The version is checked again in the write itself, so two changes made
      // from the same version cannot both succeed.
      const changed = await tx.task.updateMany({
        where: { id: taskId, version, deletedAt: null },
        data: { reviewerId: dto.reviewerId, version: { increment: 1 } },
      });
      if (changed.count !== 1) {
        throw staleVersion();
      }
      const row = await tx.task.findUniqueOrThrow({
        where: { id: taskId },
        include: { status: true },
      });
      await tx.activityEvent.create({
        data: {
          orgId: task.orgId,
          entityType: 'task',
          entityId: taskId,
          actorId: user.userId,
          eventType: 'task.reviewer_changed',
          beforeJson: { reviewerId: previous, version },
          afterJson: { reviewerId: dto.reviewerId, version: row.version },
          metadata: { reason },
        },
      });
      return toResponse(row);
    });

    await this.audit(user, taskId, previous, dto.reviewerId, reason, sourceIp);
    await this.notify(user, updated, previous, dto.reviewerId);
    return updated;
  }

  // The audit writer cannot join the transaction. The reviewer already changed
  // by now, so a failure here is logged rather than reported as a failed change.
  private async audit(
    user: AuthenticatedUser,
    taskId: string,
    previous: string | null,
    next: string,
    reason: string,
    sourceIp?: string,
  ): Promise<void> {
    try {
      await this.auditWriter.write({
        actorId: user.userId,
        actionType: 'TASK_REVIEWER_CHANGED',
        affectedEntity: 'tasks',
        affectedRecordId: taskId,
        previousValue: { reviewerId: previous },
        newValue: { reviewerId: next, reason },
        sourceIp,
        sessionId: user.sessionId,
        result: 'SUCCESS',
        correlationId: randomUUID(),
      });
    } catch (err) {
      this.logger.error(
        `Audit write failed for the reviewer change of task ${taskId}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }

  /**
   * Tells the new and the old reviewer (PRD 8.2), except whoever made the change.
   * The notification categories have none for this yet, so the closest are used
   * until Developer 1 adds one. A failure is logged, not reported.
   */
  private async notify(
    user: AuthenticatedUser,
    task: TaskResponseDto,
    previous: string | null,
    next: string,
  ): Promise<void> {
    const messages: Array<Parameters<INotificationPublisher['publish']>[0]> = [];
    if (next !== user.userId) {
      messages.push({
        recipientUserId: next,
        category: 'REVIEW_REQUEST',
        title: 'You are now the reviewer',
        message: `You were made the reviewer of "${task.title}".`,
        referenceEntity: 'tasks',
        referenceId: task.id,
      });
    }
    if (previous && previous !== user.userId) {
      messages.push({
        recipientUserId: previous,
        category: 'PROJECT_UPDATE',
        title: 'You are no longer the reviewer',
        message: `Someone else now reviews "${task.title}".`,
        referenceEntity: 'tasks',
        referenceId: task.id,
      });
    }
    for (const message of messages) {
      try {
        await this.notifications.publish(message);
      } catch (err) {
        this.logger.error(
          `Notification failed for the reviewer change of task ${task.id}`,
          err instanceof Error ? err.stack : String(err),
        );
      }
    }
  }
}
