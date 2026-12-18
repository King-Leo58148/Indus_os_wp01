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
import { Prisma, StatusCategory, TaskApprovalStatus } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { IAuditWriter, IEventBus, INotificationPublisher } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { MANAGER_ROLE } from '../projects/project-permissions';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { toApproval } from './approval.mapper';
import { emitApprovalRequested } from './approval-events';
import { GatesService } from './gates.service';
import { decodeCursor, encodeCursor } from './cursor';
import {
  ApprovalPageDto,
  ApprovalResponseDto,
  CreateApprovalDto,
  ListApprovalsQueryDto,
  ListTaskApprovalsQueryDto,
} from './dto/approvals.dto';
import { conflict, staleVersion } from './task-concurrency';
import {
  checkIdempotencyKey,
  lostRace,
  replayStored,
  requestHashOf,
  storeResponse,
} from './idempotency';

const CREATE_ENDPOINT = 'POST /tasks/{id}/approvals';
const CANCEL_ENDPOINT = 'POST /approvals/{id}/cancel';
const MAX_KEY_LENGTH = 100;
const DEFAULT_LIMIT = 50;
const DECISIONS_IN_ORDER = {
  orderBy: [{ decidedAt: 'asc' as const }, { id: 'asc' as const }],
};

export interface ApprovalOptions {
  idempotencyKey?: string;
  sourceIp?: string;
}

/** What a request for approval needs to know about its task. */
export interface ApprovalTask {
  id: string;
  orgId: string;
  projectId: string;
  title: string;
  assigneeId: string | null;
  reviewerId: string | null;
  taskTypeId: string | null;
  statusId: string;
  version: number;
  status: { id: string; name: string; category: StatusCategory; workflowId: string };
}

type Tx = Prisma.TransactionClient;

/**
 * Requests, reads and cancels approvals. A request is made on demand, or when a
 * review is completed with an approver (the hand-off, see ReviewActionsService).
 * Deciding comes in a later step.
 */
@Injectable()
export class ApprovalsService {
  private readonly logger = new Logger(ApprovalsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
    @Inject(CONTRACTS_TOKENS.NOTIFICATION_PUBLISHER)
    private readonly notifications: INotificationPublisher,
    private readonly gates: GatesService,
    @Inject(CONTRACTS_TOKENS.EVENT_BUS)
    private readonly eventBus: IEventBus,
  ) {}

  async create(
    user: AuthenticatedUser,
    taskId: string,
    dto: CreateApprovalDto,
    { idempotencyKey, sourceIp }: ApprovalOptions = {},
  ): Promise<ApprovalResponseDto> {
    if (
      idempotencyKey !== undefined &&
      (idempotencyKey.length === 0 || idempotencyKey.length > MAX_KEY_LENGTH)
    ) {
      throw new BadRequestException(
        `Idempotency-Key must be 1 to ${MAX_KEY_LENGTH} characters`,
      );
    }
    const task = await this.loadTask(taskId);
    // Permission comes first, so a repeat is refused once access is lost.
    await this.access.assertCan(user, task.projectId, 'approval.request.create');

    const requestHash = createHash('sha256')
      .update(JSON.stringify([taskId, dto.approverId, dto.dueAt]))
      .digest('hex');
    if (idempotencyKey) {
      const earlier = await this.replay(user.userId, idempotencyKey, requestHash);
      if (earlier) return earlier;
    }
    if (
      task.status.category === StatusCategory.DONE ||
      task.status.category === StatusCategory.CLOSED
    ) {
      throw conflict(
        'task_closed',
        'A finished or cancelled task cannot be sent for approval',
      );
    }
    const dueAt = this.checkDueAt(dto.dueAt);
    await this.checkApprover(task, user.userId, dto.approverId);

    let created: ApprovalResponseDto;
    try {
      created = await this.prisma.$transaction(async (tx) => {
        const approval = await this.insert(tx, task, user.userId, dto.approverId, dueAt, {
          reviewId: null,
        });
        if (idempotencyKey) {
          await tx.idempotencyKey.create({
            data: {
              userId: user.userId,
              endpoint: CREATE_ENDPOINT,
              key: idempotencyKey,
              requestHash,
              responseBody: approval as unknown as Prisma.InputJsonObject,
            },
          });
        }
        return approval;
      });
    } catch (err) {
      if (
        idempotencyKey &&
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        const earlier = await this.replay(user.userId, idempotencyKey, requestHash);
        if (earlier) return earlier;
      }
      throw err;
    }
    await this.afterRequest(user, task, created, sourceIp);
    return created;
  }

  /**
   * The approval request made when a passing review is completed with an
   * approver and a deadline. It runs inside the review's transaction, so the
   * outcome, the request and the move to Awaiting Approval happen together or not
   * at all. Checks the approver first with checkHandOff.
   */
  async handOff(
    tx: Tx,
    input: {
      task: ApprovalTask;
      requestedBy: string;
      approverId: string;
      dueAt: Date;
      reviewId: string;
      approvalStatusId: string;
      approvalStatusName: string;
    },
  ): Promise<ApprovalResponseDto> {
    const { task } = input;
    const approval = await this.insert(
      tx,
      task,
      input.requestedBy,
      input.approverId,
      input.dueAt,
      { reviewId: input.reviewId },
    );
    // The version is checked again in the write itself, so a task edited in the
    // meantime stops the hand-off instead of being overwritten.
    const moved = await tx.task.updateMany({
      where: { id: task.id, version: task.version, deletedAt: null },
      data: { statusId: input.approvalStatusId, version: { increment: 1 } },
    });
    if (moved.count !== 1) {
      throw staleVersion();
    }
    await tx.activityEvent.create({
      data: {
        orgId: task.orgId,
        entityType: 'task',
        entityId: task.id,
        actorId: input.requestedBy,
        eventType: 'task.status_changed',
        beforeJson: {
          statusId: task.status.id,
          status: task.status.name,
          version: task.version,
        },
        afterJson: {
          statusId: input.approvalStatusId,
          status: input.approvalStatusName,
          version: task.version + 1,
        },
        metadata: {
          via: 'review_completed',
          reviewId: input.reviewId,
          approvalId: approval.id,
        },
      },
    });
    return approval;
  }

  /** The checks on an approver, shared by the request and the hand-off. */
  async checkApprover(
    task: Pick<ApprovalTask, 'projectId' | 'assigneeId' | 'reviewerId' | 'taskTypeId'>,
    requesterId: string,
    approverId: string,
    alsoNot: string[] = [],
  ): Promise<void> {
    // Whoever requests an approval can never decide it (matrix O-8), and the
    // people doing or reviewing the work cannot approve it (temporary default).
    if (approverId === requesterId) {
      throw new UnprocessableEntityException(
        'The person who requests an approval cannot be its approver',
      );
    }
    if (approverId === task.assigneeId) {
      throw new UnprocessableEntityException('The approver cannot be the assignee');
    }
    if (approverId === task.reviewerId || alsoNot.includes(approverId)) {
      throw new UnprocessableEntityException('The approver cannot be the reviewer');
    }
    const block = await this.access.assignmentBlock(approverId, task.projectId);
    if (block === 'NOT_MEMBER') {
      throw new BadRequestException('approverId must be a member of the project');
    }
    if (block === 'VIEWER') {
      throw new BadRequestException('approverId cannot be a viewer');
    }
    // The approval-authority matrix (the lead, 18 Dec 2026): the project's gate
    // rule names the approver or the role approvers hold. Without one, the
    // approver must hold the manager role (default G-A).
    const gate = await this.gates.gateFor(task);
    if (gate.approverUserId && approverId !== gate.approverUserId) {
      throw new UnprocessableEntityException(
        "approverId must be the approver named in the project's gate rule",
      );
    }
    if (gate.approverUserId) return;
    const roleName = gate.approverRole ?? MANAGER_ROLE;
    const holder = await this.prisma.userRole.findFirst({
      where: { userId: approverId, role: { name: roleName, deletedAt: null } },
      select: { userId: true },
    });
    if (!holder) {
      throw new BadRequestException(`approverId must hold the ${roleName} role`);
    }
  }

  checkDueAt(value: string): Date {
    const dueAt = new Date(value);
    if (Number.isNaN(dueAt.getTime()) || dueAt.getTime() <= Date.now()) {
      throw new BadRequestException('dueAt must be a time in the future');
    }
    return dueAt;
  }

  /**
   * Needs approval.cancel. The requester, or a lead (admin, manager, project
   * admin). With an Idempotency-Key, a repeat returns the first result.
   */
  async cancel(
    user: AuthenticatedUser,
    id: string,
    { idempotencyKey, sourceIp }: ApprovalOptions = {},
  ): Promise<ApprovalResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    const approval = await this.prisma.taskApprovalRequest.findFirst({
      where: { id, task: { deletedAt: null, project: { deletedAt: null } } },
      include: {
        task: { include: { status: true } },
      },
    });
    if (!approval) {
      throw new NotFoundException('Approval not found');
    }
    const { task } = approval;
    await this.access.assertCan(user, task.projectId, 'approval.cancel');
    // Matrix C3: members may cancel only what they requested; leads may cancel any.
    if (
      approval.requestedBy !== user.userId &&
      !(await this.access.isLead(user, task.projectId))
    ) {
      throw new ForbiddenException(
        'Only the person who requested this approval, or a lead, can cancel it',
      );
    }
    // Permission comes first, so a repeat is refused once access is lost.
    const requestHash = requestHashOf([id]);
    const replay = (key: string) =>
      replayStored<ApprovalResponseDto>(
        this.prisma,
        user.userId,
        CANCEL_ENDPOINT,
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }
    if (approval.status !== TaskApprovalStatus.PENDING) throw this.notPending();

    const backTo = task.status.isApproval
      ? await this.prisma.status.findFirst({
          where: { workflowId: task.status.workflowId, isReview: true },
        })
      : null;

    let updated: ApprovalResponseDto;
    try {
      updated = await this.prisma.$transaction(async (tx) => {
        const changed = await tx.taskApprovalRequest.updateMany({
          where: { id, status: TaskApprovalStatus.PENDING },
          data: { status: TaskApprovalStatus.CANCELLED, updatedAt: new Date() },
        });
        if (changed.count !== 1) throw this.notPending();
        const row = await tx.taskApprovalRequest.findUniqueOrThrow({ where: { id } });
        const response = toApproval(row);
        await tx.activityEvent.create({
          data: {
            orgId: task.orgId,
            entityType: 'task',
            entityId: task.id,
            actorId: user.userId,
            eventType: 'task.approval_cancelled',
            beforeJson: { status: approval.status },
            afterJson: response as unknown as Prisma.InputJsonObject,
            metadata: { approvalId: id },
          },
        });
        // A task waiting for this approval goes back to review, or it would be
        // stuck: nothing else leads out of Awaiting Approval (temporary default).
        if (backTo) {
          const moved = await tx.task.updateMany({
            where: { id: task.id, version: task.version, deletedAt: null },
            data: { statusId: backTo.id, version: { increment: 1 } },
          });
          if (moved.count !== 1) throw staleVersion();
          await tx.activityEvent.create({
            data: {
              orgId: task.orgId,
              entityType: 'task',
              entityId: task.id,
              actorId: user.userId,
              eventType: 'task.status_changed',
              beforeJson: {
                statusId: task.status.id,
                status: task.status.name,
                version: task.version,
              },
              afterJson: {
                statusId: backTo.id,
                status: backTo.name,
                version: task.version + 1,
              },
              metadata: { via: 'approval_cancelled', approvalId: id },
            },
          });
        }
        if (idempotencyKey) {
          await storeResponse(
            tx,
            user.userId,
            CANCEL_ENDPOINT,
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
      'APPROVAL_CANCELLED',
      id,
      { status: approval.status },
      { ...updated },
      sourceIp,
    );
    const others = new Set([approval.approverId, approval.requestedBy]);
    others.delete(user.userId);
    for (const recipientUserId of others) {
      await this.notify({
        recipientUserId,
        category: 'PROJECT_UPDATE',
        title: 'An approval request was cancelled',
        message: `The approval request for "${task.title}" was cancelled.`,
        referenceEntity: 'approvals',
        referenceId: id,
      });
    }
    return updated;
  }

  async findOne(user: AuthenticatedUser, id: string): Promise<ApprovalResponseDto> {
    const approval = await this.prisma.taskApprovalRequest.findFirst({
      where: { id, task: { deletedAt: null, project: { deletedAt: null } } },
      include: { task: { select: { projectId: true } }, decisions: DECISIONS_IN_ORDER },
    });
    if (!approval) {
      throw new NotFoundException('Approval not found');
    }
    await this.access.assertCan(user, approval.task.projectId, 'approval.read');
    return toApproval(approval);
  }

  async listForTask(
    user: AuthenticatedUser,
    taskId: string,
    query: ListTaskApprovalsQueryDto,
  ): Promise<ApprovalPageDto> {
    const after = query.cursor ? decodeCursor(query.cursor) : undefined;
    const task = await this.prisma.task.findFirst({
      where: { id: taskId, deletedAt: null },
      select: { projectId: true },
    });
    if (!task) {
      throw new NotFoundException('Task not found');
    }
    await this.access.assertCan(user, task.projectId, 'approval.read');
    if (after) {
      const known = await this.prisma.taskApprovalRequest.findFirst({
        where: { id: after, taskId },
        select: { id: true },
      });
      if (!known) throw new BadRequestException('Invalid cursor');
    }
    return this.page({ taskId }, query.limit ?? DEFAULT_LIMIT, after);
  }

  /** Approvals on tasks in the projects the caller may read. Elsewhere there are none. */
  async list(
    user: AuthenticatedUser,
    query: ListApprovalsQueryDto,
  ): Promise<ApprovalPageDto> {
    const limit = query.limit ?? DEFAULT_LIMIT;
    const after = query.cursor ? decodeCursor(query.cursor) : undefined;

    // approval.read and task.read are granted to the same roles (matrix section 3).
    const readable = await this.access.readableProjectIds(user);
    if (readable !== 'all' && readable.length === 0) {
      return { data: [], next_cursor: null };
    }
    const readableOnly: Prisma.TaskApprovalRequestWhereInput =
      readable === 'all' ? {} : { task: { projectId: { in: readable } } };
    if (after) {
      const known = await this.prisma.taskApprovalRequest.findFirst({
        where: { id: after, ...readableOnly },
        select: { id: true },
      });
      if (!known) throw new BadRequestException('Invalid cursor');
    }
    return this.page(
      { AND: [readableOnly], approverId: query.approverId, status: query.status },
      limit,
      after,
    );
  }

  private async page(
    where: Prisma.TaskApprovalRequestWhereInput,
    limit: number,
    after?: string,
  ): Promise<ApprovalPageDto> {
    const rows = await this.prisma.taskApprovalRequest.findMany({
      where: {
        ...where,
        task: { deletedAt: null, project: { deletedAt: null } },
        // The cursor row is where the last page ended. (`skip: 1` would drop a
        // row whenever that one has since been filtered out.)
        NOT: after ? { id: after } : undefined,
      },
      include: { decisions: DECISIONS_IN_ORDER },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(after ? { cursor: { id: after } } : {}),
    });
    const page = rows.slice(0, limit);
    const now = new Date();
    return {
      data: page.map((row) => toApproval(row, now)),
      next_cursor: rows.length > limit ? encodeCursor(page[page.length - 1].id) : null,
    };
  }

  /** The request itself. One pending request per task: the task row is locked first. */
  private async insert(
    tx: Tx,
    task: ApprovalTask,
    requestedBy: string,
    approverId: string,
    dueAt: Date,
    source: { reviewId: string | null },
  ): Promise<ApprovalResponseDto> {
    await tx.$queryRaw`SELECT id FROM tasks WHERE id = ${task.id}::uuid FOR UPDATE`;
    const pending = await tx.taskApprovalRequest.findFirst({
      where: { taskId: task.id, status: TaskApprovalStatus.PENDING },
      select: { id: true },
    });
    if (pending) {
      throw conflict(
        'approval_pending',
        'This task already has an approval request waiting',
      );
    }
    const row = await tx.taskApprovalRequest.create({
      data: { taskId: task.id, requestedBy, approverId, dueAt },
    });
    const response = toApproval(row);
    await tx.activityEvent.create({
      data: {
        orgId: task.orgId,
        entityType: 'task',
        entityId: task.id,
        actorId: requestedBy,
        eventType: 'task.approval_requested',
        afterJson: response as unknown as Prisma.InputJsonObject,
        metadata: { approvalId: row.id, reviewId: source.reviewId },
      },
    });
    return response;
  }

  /**
   * Audit and the approval.requested event, after the request is saved. Used by
   * create and the hand-off. The approver's notice comes from Developer 1's
   * subscriber, not from a direct call here.
   */
  async afterRequest(
    user: Pick<AuthenticatedUser, 'userId' | 'sessionId'>,
    task: Pick<ApprovalTask, 'orgId' | 'title'>,
    approval: ApprovalResponseDto,
    sourceIp?: string,
  ): Promise<void> {
    await this.audit(
      user,
      'APPROVAL_REQUESTED',
      approval.id,
      undefined,
      { ...approval },
      sourceIp,
    );
    await emitApprovalRequested(this.eventBus, this.logger, {
      orgId: task.orgId,
      taskId: approval.taskId,
      taskTitle: task.title,
      actorId: user.userId,
      approvalId: approval.id,
      approverId: approval.approverId,
      requestedBy: approval.requestedBy,
      dueAt: approval.dueAt,
    });
  }

  private async loadTask(taskId: string): Promise<ApprovalTask> {
    const task = await this.prisma.task.findFirst({
      where: { id: taskId, deletedAt: null },
      include: { status: true },
    });
    if (!task) {
      throw new NotFoundException('Task not found');
    }
    return task;
  }

  private notPending() {
    return conflict(
      'approval_not_pending',
      'This approval request is already decided or cancelled and cannot change',
    );
  }

  private async replay(
    userId: string,
    key: string,
    requestHash: string,
  ): Promise<ApprovalResponseDto | null> {
    const stored = await this.prisma.idempotencyKey.findUnique({
      where: { userId_endpoint_key: { userId, endpoint: CREATE_ENDPOINT, key } },
    });
    if (!stored) return null;
    if (stored.requestHash !== requestHash) {
      throw new ConflictException(
        'This Idempotency-Key was already used with different details',
      );
    }
    return stored.responseBody as unknown as ApprovalResponseDto;
  }

  // The audit writer cannot join the transaction; the change has happened by
  // now, so a failure is logged rather than reported as a failed request.
  private async audit(
    user: Pick<AuthenticatedUser, 'userId' | 'sessionId'>,
    actionType: string,
    id: string,
    previous: Record<string, unknown> | undefined,
    next: Record<string, unknown>,
    sourceIp?: string,
  ): Promise<void> {
    try {
      await this.auditWriter.write({
        actorId: user.userId,
        actionType,
        affectedEntity: 'approvals',
        affectedRecordId: id,
        previousValue: previous,
        newValue: next,
        sourceIp,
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
    input: Parameters<INotificationPublisher['publish']>[0],
  ): Promise<void> {
    try {
      await this.notifications.publish(input);
    } catch (err) {
      this.logger.error(
        `Notification failed for approval ${input.referenceId}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }
}
