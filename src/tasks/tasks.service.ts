import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma, TaskApprovalStatus, TaskPriority } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { IAuditWriter, IEventBus } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import {
  CreateSubtaskDto,
  CreateTaskDto,
  ListTasksQueryDto,
  TaskPageDto,
  TaskResponseDto,
} from './dto/tasks.dto';
import { ListTaskReviewsQueryDto } from './dto/reviews.dto';
import { toApproval } from './approval.mapper';
import { recordAssignment } from './task-assignments.service';
import { emitTaskAssigned } from './task-assigned.event';
import { conflict } from './task-concurrency';
import { decodeCursor, encodeCursor } from './cursor';
import { toActivity, toResponse } from './task.mapper';

const CREATE_ENDPOINT = 'POST /tasks';
const MAX_KEY_LENGTH = 100;
const RECENT_ACTIVITY_LIMIT = 5;
const DEFAULT_LIMIT = 50;
const PARENT_CLOSED =
  'The parent task is done or cancelled, so it cannot get new subtasks';
const NO_NESTED_SUBTASKS = 'A subtask cannot have subtasks of its own (one level only)';

export interface CreateTaskOptions {
  idempotencyKey?: string;
  sourceIp?: string;
}

/** What differs between a task and a subtask create. */
interface CreateMode {
  permission: 'task.create' | 'task.subtask.create';
  endpoint: string;
  /** Set for a subtask: the parent, locked and checked inside the write. */
  parentTaskId?: string;
}

// Prisma's `contains` passes % and _ to PostgreSQL as wildcards. Escape them, so
// a search for "100%" finds "100%" and nothing else.
const escapeLike = (text: string) => text.replace(/[\\%_]/g, (char) => `\\${char}`);

// The same details give the same hash, whatever order the fields arrive in.
function hashRequest(dto: CreateTaskDto): string {
  const fields = Object.entries(dto)
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

@Injectable()
export class TasksService {
  private readonly logger = new Logger(TasksService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
    @Inject(CONTRACTS_TOKENS.EVENT_BUS)
    private readonly eventBus: IEventBus,
  ) {}

  create(
    user: AuthenticatedUser,
    dto: CreateTaskDto,
    options: CreateTaskOptions = {},
  ): Promise<TaskResponseDto> {
    return this.run(user, dto, options, {
      permission: 'task.create',
      endpoint: CREATE_ENDPOINT,
    });
  }

  /**
   * A subtask (4.1). It lives in the parent's project and list. Access follows
   * the parent's project, and the permission is task.subtask.create.
   */
  async createSubtask(
    user: AuthenticatedUser,
    parentId: string,
    sub: CreateSubtaskDto,
    options: CreateTaskOptions = {},
  ): Promise<TaskResponseDto> {
    const parent = await this.prisma.task.findFirst({
      where: { id: parentId, deletedAt: null },
      select: { projectId: true, listId: true, taskTypeId: true, parentTaskId: true },
    });
    if (!parent) {
      throw new NotFoundException('Task not found');
    }
    // Permission first, so a caller outside the project learns nothing more.
    await this.access.assertCan(user, parent.projectId, 'task.subtask.create');
    if (parent.parentTaskId) {
      throw new UnprocessableEntityException(NO_NESTED_SUBTASKS);
    }
    const taskTypeId = sub.taskTypeId ?? parent.taskTypeId;
    if (!taskTypeId) {
      throw new BadRequestException(
        'taskTypeId is required: the parent has no task type',
      );
    }
    const dto: CreateTaskDto = {
      ...sub,
      projectId: parent.projectId,
      listId: parent.listId,
      taskTypeId,
    };
    return this.run(user, dto, options, {
      permission: 'task.subtask.create',
      endpoint: `POST /tasks/${parentId}/subtasks`,
      parentTaskId: parentId,
    });
  }

  /** The live subtasks of a task, newest first. Needs task.read on the parent's project. */
  async listSubtasks(
    user: AuthenticatedUser,
    parentId: string,
    query: ListTaskReviewsQueryDto,
  ): Promise<TaskPageDto> {
    const limit = query.limit ?? DEFAULT_LIMIT;
    const after = query.cursor ? decodeCursor(query.cursor) : undefined;
    const parent = await this.prisma.task.findFirst({
      where: { id: parentId, deletedAt: null },
      select: { projectId: true },
    });
    if (!parent) {
      throw new NotFoundException('Task not found');
    }
    await this.access.assertCan(user, parent.projectId, 'task.read');
    if (after) {
      // The cursor must name a subtask of this parent, so it cannot probe others.
      const known = await this.prisma.task.findFirst({
        where: { id: after, parentTaskId: parentId },
        select: { id: true },
      });
      if (!known) throw new BadRequestException('Invalid cursor');
    }
    const rows = await this.prisma.task.findMany({
      where: {
        parentTaskId: parentId,
        deletedAt: null,
        NOT: after ? { id: after } : undefined,
      },
      include: { status: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(after ? { cursor: { id: after } } : {}),
    });
    const page = rows.slice(0, limit);
    return {
      data: page.map(toResponse),
      next_cursor: rows.length > limit ? encodeCursor(page[page.length - 1].id) : null,
    };
  }

  private async run(
    user: AuthenticatedUser,
    dto: CreateTaskDto,
    { idempotencyKey, sourceIp }: CreateTaskOptions,
    mode: CreateMode,
  ): Promise<TaskResponseDto> {
    if (
      idempotencyKey !== undefined &&
      (idempotencyKey.length === 0 || idempotencyKey.length > MAX_KEY_LENGTH)
    ) {
      throw new BadRequestException(
        `Idempotency-Key must be 1 to ${MAX_KEY_LENGTH} characters`,
      );
    }

    // Permission comes first, so a repeat is refused once access is lost.
    await this.access.assertCan(user, dto.projectId, mode.permission);
    if (dto.assigneeId) {
      await this.access.assertCan(user, dto.projectId, 'task.assign');
    }

    const requestHash = hashRequest(dto);
    if (idempotencyKey) {
      const earlier = await this.replay(
        user.userId,
        idempotencyKey,
        requestHash,
        mode.endpoint,
      );
      if (earlier) return earlier;
    }

    const references = await this.checkReferences(dto);
    let created: TaskResponseDto;
    let assignmentId: string | null;
    try {
      ({ response: created, assignmentId } = await this.insert(
        user.userId,
        dto,
        references,
        {
          idempotencyKey,
          requestHash,
          endpoint: mode.endpoint,
          parentTaskId: mode.parentTaskId,
        },
      ));
    } catch (err) {
      // Two copies of one request arrived together and the other one won. The
      // whole transaction was rolled back, so return what the winner stored.
      if (
        idempotencyKey &&
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        const earlier = await this.replay(
          user.userId,
          idempotencyKey,
          requestHash,
          mode.endpoint,
        );
        if (earlier) return earlier;
      }
      throw err;
    }

    await this.audit(user, created, sourceIp);
    if (assignmentId && created.assigneeId) {
      await emitTaskAssigned(this.eventBus, this.logger, {
        orgId: references.orgId,
        taskId: created.id,
        actorId: user.userId,
        assignmentId,
        assigneeId: created.assigneeId,
        previousAssigneeId: null,
        via: 'create',
      });
    }
    return created;
  }

  async findOne(
    user: AuthenticatedUser,
    id: string,
    withRecentActivity = false,
  ): Promise<TaskResponseDto> {
    const task = await this.prisma.task.findFirst({
      where: { id, deletedAt: null },
      include: { status: true },
    });
    if (!task) {
      throw new NotFoundException('Task not found');
    }
    await this.access.assertCan(user, task.projectId, 'task.read');

    const response = toResponse(task);
    // Document 03, GET TASK: the waiting approval request, or null. Only for
    // callers who may read approvals; for anyone else the field is left out.
    const access = await this.access.resolve(user, task.projectId);
    if (access.isAdmin || access.permissions.has('approval.read')) {
      const pending = await this.prisma.taskApprovalRequest.findFirst({
        where: { taskId: id, status: TaskApprovalStatus.PENDING },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        include: { decisions: { orderBy: [{ decidedAt: 'asc' }, { id: 'asc' }] } },
      });
      response.pendingApproval = pending ? toApproval(pending) : null;
    }
    if (withRecentActivity) {
      await this.access.assertCan(user, task.projectId, 'activity.read.task');
      const events = await this.prisma.activityEvent.findMany({
        where: { entityType: 'task', entityId: id },
        orderBy: { id: 'desc' },
        take: RECENT_ACTIVITY_LIMIT,
      });
      response.recentActivity = events.map(toActivity);
    }
    return response;
  }

  /** Tasks in the projects the caller may read. Anywhere else, there are none. */
  async list(user: AuthenticatedUser, query: ListTasksQueryDto): Promise<TaskPageDto> {
    const limit = query.limit ?? DEFAULT_LIMIT;
    const after = query.cursor ? decodeCursor(query.cursor) : undefined;

    const readable = await this.access.readableProjectIds(user);
    const nothing = { data: [], next_cursor: null };
    if (readable !== 'all') {
      if (readable.length === 0) return nothing;
      // A project the caller cannot read is not an error: it has no tasks for them.
      if (query.projectId && !readable.includes(query.projectId)) return nothing;
    }
    const readableOnly: Prisma.TaskWhereInput =
      readable === 'all' ? {} : { projectId: { in: readable } };

    // A cursor must point at a task the caller could read. Anything else is
    // refused, so a made-up ID cannot be used to probe other projects' tasks.
    // A task deleted since the last page still works: its place is kept.
    if (after) {
      const known = await this.prisma.task.findFirst({
        where: { id: after, ...readableOnly },
        select: { id: true },
      });
      if (!known) throw new BadRequestException('Invalid cursor');
    }

    const where: Prisma.TaskWhereInput = {
      deletedAt: null,
      project: { deletedAt: null },
      // The cursor task is where the last page ended, so it is not shown again.
      // (Prisma's `skip: 1` would instead drop a task whenever the cursor task
      // itself has since been deleted or filtered out.)
      NOT: after ? { id: after } : undefined,
      // Both conditions apply (AND). The projectId filter only narrows what the
      // caller may read; it can never stand in for it, whatever happens above.
      AND: [readableOnly, query.projectId ? { projectId: query.projectId } : {}],
      listId: query.listId,
      assigneeId: query.assigneeId,
      reviewerId: query.reviewerId,
      statusId: query.statusId,
      taskTypeId: query.taskTypeId,
      // A task with no due date never matches.
      dueDate: query.dueBefore ? { lte: new Date(query.dueBefore) } : undefined,
      OR: query.q
        ? [
            { title: { contains: escapeLike(query.q), mode: 'insensitive' } },
            { description: { contains: escapeLike(query.q), mode: 'insensitive' } },
          ]
        : undefined,
    };

    // One extra row tells whether another page follows.
    const rows = await this.prisma.task.findMany({
      where,
      include: { status: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(after ? { cursor: { id: after } } : {}),
    });
    const page = rows.slice(0, limit);
    return {
      data: page.map(toResponse),
      next_cursor: rows.length > limit ? encodeCursor(page[page.length - 1].id) : null,
    };
  }

  private async replay(
    userId: string,
    key: string,
    requestHash: string,
    endpoint: string,
  ): Promise<TaskResponseDto | null> {
    const stored = await this.prisma.idempotencyKey.findUnique({
      where: { userId_endpoint_key: { userId, endpoint, key } },
    });
    if (!stored) return null;
    if (stored.requestHash !== requestHash) {
      throw new ConflictException(
        'This Idempotency-Key was already used with different details',
      );
    }
    return stored.responseBody as unknown as TaskResponseDto;
  }

  /** Checks what the request points at and finds the status a new task starts in. */
  private async checkReferences(dto: CreateTaskDto) {
    const { projectId, listId, taskTypeId, assigneeId, reviewerId } = dto;
    if (assigneeId && assigneeId === reviewerId) {
      throw new UnprocessableEntityException('The reviewer cannot be the assignee');
    }
    // Both are YYYY-MM-DD, so they compare as text.
    if (dto.startDate && dto.dueDate && dto.startDate > dto.dueDate) {
      throw new BadRequestException('startDate cannot be later than dueDate');
    }

    const project = await this.prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: { orgId: true },
    });
    const { orgId } = project;

    const list = await this.prisma.taskList.findFirst({
      where: { id: listId, projectId, deletedAt: null },
    });
    if (!list) {
      throw new BadRequestException('The list does not belong to this project');
    }

    const taskType = await this.prisma.taskType.findFirst({
      where: { id: taskTypeId, orgId },
    });
    if (!taskType) {
      throw new BadRequestException('Unknown task type');
    }

    for (const [field, userId] of [
      ['assigneeId', assigneeId],
      ['reviewerId', reviewerId],
    ]) {
      if (!userId) continue;
      const block = await this.access.assignmentBlock(userId, projectId);
      if (block === 'NOT_MEMBER') {
        throw new BadRequestException(`${field} must be a member of the project`);
      }
      if (block === 'VIEWER') {
        throw new BadRequestException(`${field} cannot be a viewer`);
      }
    }

    // A workflow for this task type wins over the organization default.
    const workflow =
      (await this.prisma.workflow.findFirst({ where: { orgId, taskTypeId } })) ??
      (await this.prisma.workflow.findFirst({
        where: { orgId, taskTypeId: null, isDefault: true },
      }));
    const status =
      workflow &&
      (await this.prisma.status.findFirst({
        where: { workflowId: workflow.id, isInitial: true },
      }));
    if (!status) {
      throw new InternalServerErrorException(
        'No initial status is configured for this task type',
      );
    }

    return { orgId, statusId: status.id };
  }

  /** The task, its history and the reply to repeat are saved together or not at all. */
  private insert(
    userId: string,
    dto: CreateTaskDto,
    { orgId, statusId }: { orgId: string; statusId: string },
    repeat: {
      idempotencyKey?: string;
      requestHash: string;
      endpoint: string;
      parentTaskId?: string;
    },
  ): Promise<{ response: TaskResponseDto; assignmentId: string | null }> {
    return this.prisma.$transaction(async (tx) => {
      if (repeat.parentTaskId) {
        // Lock the parent first. DELETE takes the same lock before it looks for
        // open subtasks, so a subtask cannot appear under a parent that is
        // being deleted, and the other way round.
        const locked = await tx.$queryRaw<
          { parent_task_id: string | null; category: string }[]
        >`
          SELECT t.parent_task_id, s.category::text AS category
          FROM tasks t JOIN statuses s ON s.id = t.status_id
          WHERE t.id = ${repeat.parentTaskId}::uuid AND t.deleted_at IS NULL
          FOR UPDATE OF t`;
        if (locked.length === 0) {
          throw new NotFoundException('Task not found');
        }
        if (locked[0].parent_task_id) {
          throw new UnprocessableEntityException(NO_NESTED_SUBTASKS);
        }
        // category is the database label (the @map value), not the enum name.
        // TEMPORARY default, awaiting the lead: no new work under a finished
        // parent. Read under the lock, so a move to Done cannot slip past.
        if (locked[0].category === 'done' || locked[0].category === 'closed') {
          throw conflict('parent_closed', PARENT_CLOSED);
        }
      }
      const task = await tx.task.create({
        data: {
          orgId,
          parentTaskId: repeat.parentTaskId,
          statusId,
          projectId: dto.projectId,
          listId: dto.listId,
          taskTypeId: dto.taskTypeId,
          title: dto.title,
          description: dto.description,
          priority: dto.priority ?? TaskPriority.NONE,
          assigneeId: dto.assigneeId,
          reviewerId: dto.reviewerId,
          createdBy: userId,
          startDate: dto.startDate ? new Date(dto.startDate) : null,
          dueDate: dto.dueDate ? new Date(dto.dueDate) : null,
        },
        include: { status: true },
      });
      const response = toResponse(task);
      const json = response as unknown as Prisma.InputJsonObject;

      await tx.activityEvent.create({
        data: {
          orgId,
          entityType: 'task',
          entityId: task.id,
          actorId: userId,
          eventType: 'task.created',
          afterJson: json,
        },
      });
      if (repeat.parentTaskId) {
        // The parent's own history shows that a subtask was added.
        await tx.activityEvent.create({
          data: {
            orgId,
            entityType: 'task',
            entityId: repeat.parentTaskId,
            actorId: userId,
            eventType: 'task.subtask_created',
            metadata: { subtaskId: task.id, title: task.title },
          },
        });
      }
      // Assignment history starts with the first assignee (D2-04).
      let assignmentId: string | null = null;
      if (task.assigneeId) {
        ({ id: assignmentId } = await recordAssignment(tx, {
          taskId: task.id,
          previousAssigneeId: null,
          assigneeId: task.assigneeId,
          assignedBy: userId,
          via: 'create',
        }));
      }

      if (repeat.idempotencyKey) {
        await tx.idempotencyKey.create({
          data: {
            userId,
            endpoint: repeat.endpoint,
            key: repeat.idempotencyKey,
            requestHash: repeat.requestHash,
            responseBody: json,
          },
        });
      }
      return { response, assignmentId };
    });
  }

  // The audit writer cannot join the transaction. The task already exists by
  // now, so a failure here is logged rather than reported as a failed create.
  private async audit(
    user: AuthenticatedUser,
    task: TaskResponseDto,
    sourceIp?: string,
  ): Promise<void> {
    try {
      await this.auditWriter.write({
        actorId: user.userId,
        actionType: 'TASK_CREATED',
        affectedEntity: 'tasks',
        affectedRecordId: task.id,
        newValue: task as unknown as Record<string, unknown>,
        sourceIp,
        sessionId: user.sessionId,
        result: 'SUCCESS',
        correlationId: randomUUID(),
      });
    } catch (err) {
      this.logger.error(
        `Audit write failed for created task ${task.id}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }
}
