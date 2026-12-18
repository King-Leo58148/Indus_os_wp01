import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { IAuditWriter, IEventBus } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { toAssignment } from './assignment.mapper';
import { decodeCursor, encodeCursor } from './cursor';
import {
  AssignmentVia,
  AssignTaskDto,
  AssignTaskResultDto,
  ListTaskAssignmentsQueryDto,
  TaskAssignmentPageDto,
} from './dto/assignments.dto';
import { parseIfMatch, staleVersion } from './task-concurrency';
import { toResponse } from './task.mapper';
import { emitTaskAssigned } from './task-assigned.event';

const DEFAULT_LIMIT = 50;

export interface AssignOptions {
  /** The raw If-Match header: the task version the caller last read. */
  ifMatch?: string;
  sourceIp?: string;
}

/**
 * Adds one row of assignment history. Called inside the transaction that
 * changes the assignee (task create, PATCH, POST /tasks/{id}/assignments), so
 * the history and the task never disagree.
 */
export async function recordAssignment(
  tx: Pick<Prisma.TransactionClient, 'taskAssignment'>,
  entry: {
    taskId: string;
    previousAssigneeId: string | null;
    assigneeId: string | null;
    assignedBy: string;
    reason?: string | null;
    via: AssignmentVia;
  },
) {
  return tx.taskAssignment.create({
    data: { ...entry, reason: entry.reason ?? null },
  });
}

/**
 * Assignment with history (D2-04, the lead's PDF): who assigned the task to
 * whom, replacing whom, why and when. PATCH still changes the assignee too, and
 * also writes a history row (without a reason).
 */
@Injectable()
export class TaskAssignmentsService {
  private readonly logger = new Logger(TaskAssignmentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
    @Inject(CONTRACTS_TOKENS.EVENT_BUS)
    private readonly eventBus: IEventBus,
  ) {}

  async assign(
    user: AuthenticatedUser,
    taskId: string,
    dto: AssignTaskDto,
    { ifMatch, sourceIp }: AssignOptions = {},
  ): Promise<AssignTaskResultDto> {
    const task = await this.prisma.task.findFirst({
      where: { id: taskId, deletedAt: null },
      include: { status: true },
    });
    if (!task) {
      throw new NotFoundException('Task not found');
    }
    // Permission comes first, so a non-member learns nothing about the task.
    await this.access.assertCan(user, task.projectId, 'task.assign');

    const version = parseIfMatch(ifMatch);
    if (task.version !== version) {
      throw staleVersion(task.version);
    }

    const reason = dto.reason?.trim();
    if (!reason) {
      throw new UnprocessableEntityException('Assigning a task needs a reason');
    }
    if (dto.assigneeId === task.reviewerId) {
      throw new UnprocessableEntityException('The reviewer cannot be the assignee');
    }
    if (dto.assigneeId === task.assigneeId) {
      throw new BadRequestException('That user is already the assignee');
    }
    const block = await this.access.assignmentBlock(dto.assigneeId, task.projectId);
    if (block === 'NOT_MEMBER') {
      throw new BadRequestException('assigneeId must be a member of the project');
    }
    if (block === 'VIEWER') {
      throw new BadRequestException('assigneeId cannot be a viewer');
    }

    const previous = task.assigneeId;
    const result = await this.prisma.$transaction(async (tx) => {
      // The version is checked again in the write itself, so two changes made
      // from the same version cannot both succeed.
      const changed = await tx.task.updateMany({
        where: { id: taskId, version, deletedAt: null },
        data: { assigneeId: dto.assigneeId, version: { increment: 1 } },
      });
      if (changed.count !== 1) {
        throw staleVersion();
      }
      const row = await tx.task.findUniqueOrThrow({
        where: { id: taskId },
        include: { status: true },
      });
      const assignment = await recordAssignment(tx, {
        taskId,
        previousAssigneeId: previous,
        assigneeId: dto.assigneeId,
        assignedBy: user.userId,
        reason,
        via: 'assignment',
      });
      await tx.activityEvent.create({
        data: {
          orgId: task.orgId,
          entityType: 'task',
          entityId: taskId,
          actorId: user.userId,
          eventType: 'task.assigned',
          beforeJson: { assigneeId: previous, version },
          afterJson: { assigneeId: dto.assigneeId, version: row.version },
          metadata: { reason, assignmentId: assignment.id },
        },
      });
      return { ...toAssignment(assignment), task: toResponse(row) };
    });

    await this.audit(user, taskId, previous, result, sourceIp);
    await emitTaskAssigned(this.eventBus, this.logger, {
      orgId: task.orgId,
      taskId,
      actorId: user.userId,
      assignmentId: result.id,
      assigneeId: dto.assigneeId,
      previousAssigneeId: previous,
      via: 'assignment',
    });
    return result;
  }

  /** The task's assignment history, newest first. Needs task.read. */
  async list(
    user: AuthenticatedUser,
    taskId: string,
    query: ListTaskAssignmentsQueryDto,
  ): Promise<TaskAssignmentPageDto> {
    const limit = query.limit ?? DEFAULT_LIMIT;
    const after = query.cursor ? decodeCursor(query.cursor) : undefined;
    const task = await this.prisma.task.findFirst({
      where: { id: taskId, deletedAt: null },
      select: { projectId: true },
    });
    if (!task) {
      throw new NotFoundException('Task not found');
    }
    await this.access.assertCan(user, task.projectId, 'task.read');
    if (after) {
      // The cursor must name a row of this task, so it cannot probe others.
      const known = await this.prisma.taskAssignment.findFirst({
        where: { id: after, taskId },
        select: { id: true },
      });
      if (!known) throw new BadRequestException('Invalid cursor');
    }
    const rows = await this.prisma.taskAssignment.findMany({
      where: { taskId, NOT: after ? { id: after } : undefined },
      orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(after ? { cursor: { id: after } } : {}),
    });
    const page = rows.slice(0, limit);
    return {
      data: page.map(toAssignment),
      next_cursor: rows.length > limit ? encodeCursor(page[page.length - 1].id) : null,
    };
  }

  // The audit writer cannot join the transaction. The assignee already changed
  // by now, so a failure here is logged rather than reported as a failed change.
  private async audit(
    user: AuthenticatedUser,
    taskId: string,
    previous: string | null,
    result: AssignTaskResultDto,
    sourceIp?: string,
  ): Promise<void> {
    try {
      await this.auditWriter.write({
        actorId: user.userId,
        actionType: 'TASK_ASSIGNED',
        affectedEntity: 'tasks',
        affectedRecordId: taskId,
        previousValue: { assigneeId: previous },
        newValue: {
          assigneeId: result.assigneeId,
          reason: result.reason,
          assignmentId: result.id,
        },
        sourceIp,
        sessionId: user.sessionId,
        result: 'SUCCESS',
        correlationId: randomUUID(),
      });
    } catch (err) {
      this.logger.error(
        `Audit write failed for the assignment of task ${taskId}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }
}
