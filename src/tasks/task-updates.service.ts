import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma, StatusCategory, TaskPriority } from '@prisma/client';
import { randomUUID } from 'crypto';
import { IAuditWriter, IEventBus } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { TaskResponseDto, UpdateTaskDto } from './dto/tasks.dto';
import { conflict, parseIfMatch, staleVersion } from './task-concurrency';
import { recordAssignment } from './task-assignments.service';
import { emitTaskAssigned } from './task-assigned.event';
import { toResponse } from './task.mapper';

export interface UpdateOptions {
  /** The raw If-Match header: the task version the caller last read. */
  ifMatch?: string;
  sourceIp?: string;
}

// What the activity event and the audit entry record about a field.
type Snapshot = Record<string, string | null>;

const day = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;

/**
 * Changes a task's own fields. The reviewer and the status are not among them:
 * each has its own route, and an attempt to send them here is refused.
 */
@Injectable()
export class TaskUpdatesService {
  private readonly logger = new Logger(TaskUpdatesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
    @Inject(CONTRACTS_TOKENS.EVENT_BUS)
    private readonly eventBus: IEventBus,
  ) {}

  async update(
    user: AuthenticatedUser,
    taskId: string,
    dto: UpdateTaskDto,
    { ifMatch, sourceIp }: UpdateOptions = {},
  ): Promise<TaskResponseDto> {
    const task = await this.prisma.task.findFirst({
      where: { id: taskId, deletedAt: null },
      include: { status: true },
    });
    if (!task) {
      throw new NotFoundException('Task not found');
    }
    // Permission comes first, so a non-member learns nothing about the task.
    await this.access.assertCan(user, task.projectId, 'task.update');

    // The reviewer and the status have their own routes (matrix O-2 and O-4).
    // Null counts as sent.
    const refused = (
      ['reviewerId', 'reviewer_id', 'statusId', 'status_id'] as const
    ).filter((field) => dto[field] !== undefined);
    if (refused.length > 0) {
      throw new UnprocessableEntityException(
        `${refused.join(' and ')} cannot be changed here: ` +
          'use the reviewer route for the reviewer and the transition routes for the status',
      );
    }

    const wanted = this.fieldsGiven(dto);
    if (wanted.length === 0) {
      throw new BadRequestException('Send at least one field to change');
    }
    if (dto.assigneeId !== undefined) {
      await this.access.assertCan(user, task.projectId, 'task.assign');
    }
    if (dto.listId !== undefined) {
      await this.access.assertCan(user, task.projectId, 'task.move.list');
    }

    const version = parseIfMatch(ifMatch);
    if (task.version !== version) {
      throw staleVersion(task.version);
    }

    const data = await this.checkAndBuild(task, dto);
    const before: Snapshot = {};
    const after: Snapshot = {};
    for (const [field, value] of Object.entries(data)) {
      const was = this.read(task, field);
      const now = this.render(value);
      if (was !== now) {
        before[field] = was;
        after[field] = now;
      }
    }
    // Nothing differs from what is stored: no new version, no history.
    if (Object.keys(after).length === 0) {
      return toResponse(task);
    }

    const { updated, assignmentId } = await this.prisma.$transaction(async (tx) => {
      // The version is checked again in the write itself, so two changes made
      // from the same version cannot both succeed.
      const changed = await tx.task.updateMany({
        where: { id: taskId, version, deletedAt: null },
        data: { ...data, version: { increment: 1 } },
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
          eventType: 'task.updated',
          beforeJson: { ...before, version },
          afterJson: { ...after, version: row.version },
        },
      });
      // A change of assignee is also kept in the assignment history (D2-04),
      // without a reason: PATCH has none. POST /tasks/{id}/assignments takes one.
      let assignmentId: string | null = null;
      if ('assigneeId' in after) {
        ({ id: assignmentId } = await recordAssignment(tx, {
          taskId,
          previousAssigneeId: task.assigneeId,
          assigneeId: row.assigneeId,
          assignedBy: user.userId,
          via: 'update',
        }));
      }
      return { updated: toResponse(row), assignmentId };
    });

    await this.audit(user, taskId, before, after, sourceIp);
    // Clearing the assignee assigns nobody, so there is no event.
    if (assignmentId && updated.assigneeId) {
      await emitTaskAssigned(this.eventBus, this.logger, {
        orgId: task.orgId,
        taskId,
        actorId: user.userId,
        assignmentId,
        assigneeId: updated.assigneeId,
        previousAssigneeId: task.assigneeId,
        via: 'update',
      });
    }
    return updated;
  }

  /**
   * Soft delete (needs task.delete: admin, manager, project admin). Refused
   * while the task has an open subtask (the lead, 18 Dec 2026): one that is
   * not deleted and not in a done or closed status.
   */
  async remove(
    user: AuthenticatedUser,
    taskId: string,
    { ifMatch, sourceIp }: UpdateOptions = {},
  ): Promise<void> {
    const task = await this.prisma.task.findFirst({
      where: { id: taskId, deletedAt: null, project: { deletedAt: null } },
    });
    if (!task) {
      throw new NotFoundException('Task not found');
    }
    await this.access.assertCan(user, task.projectId, 'task.delete');
    const version = parseIfMatch(ifMatch);
    if (task.version !== version) {
      throw staleVersion(task.version);
    }

    const deletedAt = new Date();
    await this.prisma.$transaction(async (tx) => {
      // The version-checked write locks the task row first, so the subtask
      // check below cannot race another change to this task.
      const changed = await tx.task.updateMany({
        where: { id: taskId, version, deletedAt: null },
        data: { deletedAt, version: { increment: 1 } },
      });
      if (changed.count !== 1) {
        throw staleVersion();
      }
      const open = await tx.task.count({
        where: {
          parentTaskId: taskId,
          deletedAt: null,
          status: { category: { notIn: [StatusCategory.DONE, StatusCategory.CLOSED] } },
        },
      });
      if (open > 0) {
        throw conflict(
          'open_subtasks',
          `The task has ${open} open subtask${open === 1 ? '' : 's'}: finish, cancel or delete them first`,
        );
      }
      await tx.activityEvent.create({
        data: {
          orgId: task.orgId,
          entityType: 'task',
          entityId: taskId,
          actorId: user.userId,
          eventType: 'task.deleted',
          beforeJson: { deletedAt: null, version },
          afterJson: { deletedAt: deletedAt.toISOString(), version: version + 1 },
        },
      });
    });

    try {
      await this.auditWriter.write({
        actorId: user.userId,
        actionType: 'TASK_DELETED',
        affectedEntity: 'tasks',
        affectedRecordId: taskId,
        previousValue: { deletedAt: null, version },
        newValue: { deletedAt: deletedAt.toISOString(), version: version + 1 },
        sourceIp,
        sessionId: user.sessionId,
        result: 'SUCCESS',
        correlationId: randomUUID(),
      });
    } catch (err) {
      this.logger.error(
        `Audit write failed for the deletion of task ${taskId}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }

  /** The fields the caller sent, leaving out the ones refused above. */
  private fieldsGiven(dto: UpdateTaskDto): string[] {
    return (
      [
        'listId',
        'title',
        'description',
        'taskTypeId',
        'assigneeId',
        'priority',
        'startDate',
        'dueDate',
      ] as const
    ).filter((field) => dto[field] !== undefined);
  }

  /** Checks what the change points at, and returns it as the data to write. */
  private async checkAndBuild(
    task: {
      projectId: string;
      orgId: string;
      assigneeId: string | null;
      reviewerId: string | null;
      startDate: Date | null;
      dueDate: Date | null;
    },
    dto: UpdateTaskDto,
  ): Promise<Prisma.TaskUncheckedUpdateManyInput> {
    const data: Prisma.TaskUncheckedUpdateManyInput = {};

    if (dto.title !== undefined) data.title = dto.title;
    if (dto.description !== undefined) data.description = dto.description;
    if (dto.priority !== undefined) data.priority = dto.priority ?? TaskPriority.NONE;

    if (dto.listId !== undefined) {
      const list = await this.prisma.taskList.findFirst({
        where: { id: dto.listId, projectId: task.projectId, deletedAt: null },
      });
      if (!list) {
        throw new BadRequestException('The list does not belong to this project');
      }
      data.listId = dto.listId;
    }

    if (dto.taskTypeId !== undefined) {
      const taskType = await this.prisma.taskType.findFirst({
        where: { id: dto.taskTypeId, orgId: task.orgId },
      });
      if (!taskType) {
        throw new BadRequestException('Unknown task type');
      }
      data.taskTypeId = dto.taskTypeId;
    }

    if (dto.assigneeId !== undefined) {
      if (dto.assigneeId !== null && dto.assigneeId !== task.assigneeId) {
        const block = await this.access.assignmentBlock(dto.assigneeId, task.projectId);
        if (block === 'NOT_MEMBER') {
          throw new BadRequestException('assigneeId must be a member of the project');
        }
        if (block === 'VIEWER') {
          throw new BadRequestException('assigneeId cannot be a viewer');
        }
      }
      if (dto.assigneeId !== null && dto.assigneeId === task.reviewerId) {
        throw new UnprocessableEntityException('The reviewer cannot be the assignee');
      }
      data.assigneeId = dto.assigneeId;
    }

    // Both are YYYY-MM-DD, so they compare as text. The dates that will be
    // stored are compared, whichever of the two the caller sent.
    const start = dto.startDate === undefined ? day(task.startDate) : dto.startDate;
    const due = dto.dueDate === undefined ? day(task.dueDate) : dto.dueDate;
    if (start && due && start > due) {
      throw new BadRequestException('startDate cannot be later than dueDate');
    }
    if (dto.startDate !== undefined) {
      data.startDate = dto.startDate ? new Date(dto.startDate) : null;
    }
    if (dto.dueDate !== undefined) {
      data.dueDate = dto.dueDate ? new Date(dto.dueDate) : null;
    }
    return data;
  }

  private read(task: Record<string, unknown>, field: string): string | null {
    const value = task[field];
    return value instanceof Date ? day(value) : ((value as string | null) ?? null);
  }

  private render(value: unknown): string | null {
    return value instanceof Date ? day(value) : ((value as string | null) ?? null);
  }

  // The audit writer cannot join the transaction. The task already changed by
  // now, so a failure here is logged rather than reported as a failed update.
  private async audit(
    user: AuthenticatedUser,
    taskId: string,
    before: Snapshot,
    after: Snapshot,
    sourceIp?: string,
  ): Promise<void> {
    try {
      await this.auditWriter.write({
        actorId: user.userId,
        actionType: 'TASK_UPDATED',
        affectedEntity: 'tasks',
        affectedRecordId: taskId,
        previousValue: before,
        newValue: after,
        sourceIp,
        sessionId: user.sessionId,
        result: 'SUCCESS',
        correlationId: randomUUID(),
      });
    } catch (err) {
      this.logger.error(
        `Audit write failed for the update of task ${taskId}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }
}
