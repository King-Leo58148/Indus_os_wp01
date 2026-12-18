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
import { Prisma, ProjectMemberRole, ReviewStatus } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { IAuditWriter, INotificationPublisher } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { GatesService } from './gates.service';
import { ApprovalsService } from './approvals.service';
import { conflict } from './task-concurrency';
import { decodeCursor, encodeCursor } from './cursor';
import {
  CancelReviewDto,
  CompleteReviewDto,
  CompleteReviewResultDto,
  CreateReviewCommentDto,
  ListTaskReviewsQueryDto,
  ReviewCommentPageDto,
  ReviewCommentResponseDto,
  ReviewResponseDto,
} from './dto/reviews.dto';
import { ApprovalResponseDto } from './dto/approvals.dto';
import { toReview, toReviewComment } from './review.mapper';
import {
  checkIdempotencyKey,
  lostRace,
  replayStored,
  requestHashOf,
  storeResponse,
} from './idempotency';

const COMMENT_ENDPOINT = 'POST /reviews/{id}/comments';
const COMPLETE_ENDPOINT = 'POST /reviews/{id}/complete';
const MAX_KEY_LENGTH = 100;
const DEFAULT_LIMIT = 50;

export interface ReviewActionOptions {
  idempotencyKey?: string;
  sourceIp?: string;
}

type Loaded = Prisma.ReviewGetPayload<{
  include: { task: { include: { status: true } } };
}>;

/** Complete, cancel and comment on a review. */
@Injectable()
export class ReviewActionsService {
  private readonly logger = new Logger(ReviewActionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
    @Inject(CONTRACTS_TOKENS.NOTIFICATION_PUBLISHER)
    private readonly notifications: INotificationPublisher,
    private readonly approvals: ApprovalsService,
    private readonly gates: GatesService,
  ) {}

  /**
   * Records the outcome. Only the named reviewer may do it; an admin may too,
   * and that is audited as an override (matrix C4). A decided review never
   * changes again (O-7). Nothing else happens to the task here.
   * With an Idempotency-Key, a repeat of the same request returns the first
   * result, although the review is no longer pending.
   */
  async complete(
    user: AuthenticatedUser,
    id: string,
    dto: CompleteReviewDto,
    { idempotencyKey, sourceIp }: ReviewActionOptions = {},
  ): Promise<CompleteReviewResultDto> {
    checkIdempotencyKey(idempotencyKey);
    const review = await this.load(id);
    const access = await this.access.resolve(user, review.task.projectId);
    if (!access.isAdmin && !access.permissions.has('review.complete')) {
      throw new ForbiddenException('Missing review.complete in this project');
    }
    const override = review.reviewerId !== user.userId;
    if (override && !access.isAdmin) {
      throw new ForbiddenException('Only the named reviewer can complete this review');
    }
    // Permission comes first, so a repeat is refused once access is lost.
    const requestHash = requestHashOf([
      id,
      dto.status,
      dto.summary,
      dto.approverId ?? null,
      dto.approvalDueAt ?? null,
    ]);
    const replay = (key: string) =>
      replayStored<CompleteReviewResultDto>(
        this.prisma,
        user.userId,
        COMPLETE_ENDPOINT,
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }
    this.assertPending(review);
    const handOff = await this.planHandOff(user, access, review, dto);

    let approval: ApprovalResponseDto | null = null;
    let updated: ReviewResponseDto;
    try {
      updated = await this.prisma.$transaction(async (tx) => {
        const now = new Date();
        // The status is checked again in the write: two completions cannot both win.
        const changed = await tx.review.updateMany({
          where: { id, status: ReviewStatus.PENDING },
          data: {
            status: dto.status,
            summary: dto.summary,
            completedAt: now,
            completedBy: user.userId,
          },
        });
        if (changed.count !== 1) throw this.notPending();
        const row = await tx.review.findUniqueOrThrow({ where: { id } });
        const response = toReview(row);
        await tx.activityEvent.create({
          data: {
            orgId: review.task.orgId,
            entityType: 'task',
            entityId: review.taskId,
            actorId: user.userId,
            eventType: 'task.review_completed',
            beforeJson: { status: review.status },
            afterJson: response as unknown as Prisma.InputJsonObject,
            metadata: { reviewId: id, override },
          },
        });
        // The hand-off is part of this transaction: the outcome, the approval
        // request and the move to Awaiting Approval are saved together or not at all.
        if (handOff) {
          // The gates see this review's outcome, as it is saved above (PR 6.3).
          await this.gates.assertReadyForApproval(tx, review.task);
          approval = await this.approvals.handOff(tx, {
            task: review.task,
            requestedBy: user.userId,
            reviewId: id,
            ...handOff,
          });
        }
        if (idempotencyKey) {
          const result: CompleteReviewResultDto = { ...response, approval };
          await storeResponse(
            tx,
            user.userId,
            COMPLETE_ENDPOINT,
            idempotencyKey,
            requestHash,
            result,
          );
        }
        return response;
      });
    } catch (err) {
      // The same request arrived twice at once and the other copy won.
      if (idempotencyKey && lostRace(err, 'review_not_pending')) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }
      throw err;
    }

    await this.audit(user, override ? 'REVIEW_COMPLETED_OVERRIDE' : 'REVIEW_COMPLETED', {
      id,
      previous: { status: review.status },
      next: {
        ...updated,
        override,
        approvalId: (approval as ApprovalResponseDto | null)?.id ?? null,
      },
      sourceIp,
    });
    if (approval) {
      await this.approvals.afterRequest(user, review.task, approval, sourceIp);
    }
    await this.notify(user, review.createdBy, {
      title: 'A review was completed',
      message: `The ${review.reviewType} review of "${review.task.title}" is ${updated.status}.`,
      referenceId: id,
    });
    return { ...updated, approval };
  }

  /**
   * Cancels a pending review, with a reason. The person who requested it may
   * (they hold review.create); an admin or a project admin may as an audited
   * override. The reason is kept in the summary, and the cancelling user and time
   * in completed_by and completed_at: no column exists for them (temporary).
   */
  async cancel(
    user: AuthenticatedUser,
    id: string,
    dto: CancelReviewDto,
    { sourceIp }: ReviewActionOptions = {},
  ): Promise<ReviewResponseDto> {
    const review = await this.load(id);
    const access = await this.access.resolve(user, review.task.projectId);
    if (!access.isAdmin && !access.permissions.has('review.create')) {
      throw new ForbiddenException('Missing review.create in this project');
    }
    const override = review.createdBy !== user.userId;
    if (
      override &&
      !access.isAdmin &&
      !(await this.isProjectAdmin(user, review.task.projectId))
    ) {
      throw new ForbiddenException(
        'Only the person who requested this review, or a project admin, can cancel it',
      );
    }
    const reason = dto.reason?.trim();
    if (!reason) {
      throw new UnprocessableEntityException('Cancelling a review needs a reason');
    }
    this.assertPending(review);

    const updated = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.review.updateMany({
        where: { id, status: ReviewStatus.PENDING },
        data: {
          status: ReviewStatus.CANCELLED,
          summary: reason,
          completedAt: new Date(),
          completedBy: user.userId,
        },
      });
      if (changed.count !== 1) throw this.notPending();
      const row = await tx.review.findUniqueOrThrow({ where: { id } });
      const response = toReview(row);
      await tx.activityEvent.create({
        data: {
          orgId: review.task.orgId,
          entityType: 'task',
          entityId: review.taskId,
          actorId: user.userId,
          eventType: 'task.review_cancelled',
          beforeJson: { status: review.status },
          afterJson: response as unknown as Prisma.InputJsonObject,
          metadata: { reviewId: id, reason, override },
        },
      });
      return response;
    });

    await this.audit(user, override ? 'REVIEW_CANCELLED_OVERRIDE' : 'REVIEW_CANCELLED', {
      id,
      previous: { status: review.status },
      next: { ...updated, reason, override },
      sourceIp,
    });
    await this.notify(user, review.reviewerId, {
      title: 'A review was cancelled',
      message: `The ${review.reviewType} review of "${review.task.title}" was cancelled.`,
      referenceId: id,
    });
    return updated;
  }

  async comment(
    user: AuthenticatedUser,
    id: string,
    dto: CreateReviewCommentDto,
    { idempotencyKey }: ReviewActionOptions = {},
  ): Promise<ReviewCommentResponseDto> {
    if (
      idempotencyKey !== undefined &&
      (idempotencyKey.length === 0 || idempotencyKey.length > MAX_KEY_LENGTH)
    ) {
      throw new BadRequestException(
        `Idempotency-Key must be 1 to ${MAX_KEY_LENGTH} characters`,
      );
    }
    const review = await this.load(id);
    await this.access.assertCan(user, review.task.projectId, 'review.comment');

    const requestHash = createHash('sha256')
      .update(JSON.stringify([id, dto.body, dto.parentId ?? null]))
      .digest('hex');
    if (idempotencyKey) {
      const earlier = await this.replay(user.userId, idempotencyKey, requestHash);
      if (earlier) return earlier;
    }
    if (dto.parentId) {
      // A reply must stay inside the thread of this review.
      const parent = await this.prisma.reviewComment.findFirst({
        where: { id: dto.parentId, reviewId: id },
        select: { id: true },
      });
      if (!parent) {
        throw new BadRequestException('parentId must be a comment on this review');
      }
    }

    let created: ReviewCommentResponseDto;
    try {
      created = await this.prisma.$transaction(async (tx) => {
        const row = await tx.reviewComment.create({
          data: {
            reviewId: id,
            parentId: dto.parentId,
            authorId: user.userId,
            body: dto.body,
          },
        });
        const response = toReviewComment(row);
        await tx.activityEvent.create({
          data: {
            orgId: review.task.orgId,
            entityType: 'task',
            entityId: review.taskId,
            actorId: user.userId,
            eventType: 'task.review_commented',
            metadata: { reviewId: id, commentId: row.id },
          },
        });
        if (idempotencyKey) {
          await tx.idempotencyKey.create({
            data: {
              userId: user.userId,
              endpoint: COMMENT_ENDPOINT,
              key: idempotencyKey,
              requestHash,
              responseBody: response as unknown as Prisma.InputJsonObject,
            },
          });
        }
        return response;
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

    // Tell the other side of the review.
    const other =
      user.userId === review.reviewerId ? review.createdBy : review.reviewerId;
    await this.notify(user, other, {
      title: 'New comment on a review',
      message: `There is a new comment on the ${review.reviewType} review of "${review.task.title}".`,
      referenceId: id,
    });
    return created;
  }

  /** Oldest first, so a thread reads in order. Needs review.read. */
  async listComments(
    user: AuthenticatedUser,
    id: string,
    query: ListTaskReviewsQueryDto,
  ): Promise<ReviewCommentPageDto> {
    const limit = query.limit ?? DEFAULT_LIMIT;
    const after = query.cursor ? decodeCursor(query.cursor) : undefined;
    const review = await this.load(id);
    await this.access.assertCan(user, review.task.projectId, 'review.read');
    if (after) {
      const known = await this.prisma.reviewComment.findFirst({
        where: { id: after, reviewId: id },
        select: { id: true },
      });
      if (!known) throw new BadRequestException('Invalid cursor');
    }
    const rows = await this.prisma.reviewComment.findMany({
      where: { reviewId: id, NOT: after ? { id: after } : undefined },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit + 1,
      ...(after ? { cursor: { id: after } } : {}),
    });
    const page = rows.slice(0, limit);
    return {
      data: page.map(toReviewComment),
      next_cursor: rows.length > limit ? encodeCursor(page[page.length - 1].id) : null,
    };
  }

  /**
   * Works out the hand-off, if the request asks for one, and refuses a bad one
   * before anything is written. Needs a passing outcome, an approver and a
   * deadline, and a task that is in review.
   */
  private async planHandOff(
    user: AuthenticatedUser,
    access: { isAdmin: boolean; permissions: ReadonlySet<string> },
    review: Loaded,
    dto: CompleteReviewDto,
  ) {
    if (!dto.approverId && !dto.approvalDueAt) return null;
    if (!dto.approverId || !dto.approvalDueAt) {
      throw new BadRequestException('approverId and approvalDueAt are needed together');
    }
    if (dto.status === ReviewStatus.FAILED) {
      throw new BadRequestException('Only a passing review can be handed to an approver');
    }
    if (!access.isAdmin && !access.permissions.has('approval.request.create')) {
      throw new ForbiddenException('Missing approval.request.create in this project');
    }
    const { task } = review;
    if (!task.status.isReview && !task.status.isQa) {
      throw conflict(
        'approval_not_allowed',
        'A task can be handed to an approver only while it is in review or QA',
      );
    }
    const target = await this.prisma.status.findFirst({
      where: { workflowId: task.status.workflowId, isApproval: true },
    });
    if (!target) {
      throw conflict('approval_not_allowed', 'This workflow has no approval status');
    }
    const dueAt = this.approvals.checkDueAt(dto.approvalDueAt);
    await this.approvals.checkApprover(task, user.userId, dto.approverId, [
      review.reviewerId,
    ]);
    return {
      approverId: dto.approverId,
      dueAt,
      approvalStatusId: target.id,
      approvalStatusName: target.name,
    };
  }

  private async load(id: string): Promise<Loaded> {
    const review = await this.prisma.review.findFirst({
      where: { id, task: { deletedAt: null, project: { deletedAt: null } } },
      include: { task: { include: { status: true } } },
    });
    if (!review) {
      throw new NotFoundException('Review not found');
    }
    return review;
  }

  private assertPending(review: Loaded): void {
    if (review.status !== ReviewStatus.PENDING) throw this.notPending();
  }

  private notPending() {
    return conflict(
      'review_not_pending',
      'This review is already decided or cancelled and cannot change',
    );
  }

  private async isProjectAdmin(user: AuthenticatedUser, projectId: string) {
    const membership = await this.prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId, userId: user.userId } },
      select: { role: true },
    });
    return membership?.role === ProjectMemberRole.ADMIN;
  }

  private async replay(
    userId: string,
    key: string,
    requestHash: string,
  ): Promise<ReviewCommentResponseDto | null> {
    const stored = await this.prisma.idempotencyKey.findUnique({
      where: { userId_endpoint_key: { userId, endpoint: COMMENT_ENDPOINT, key } },
    });
    if (!stored) return null;
    if (stored.requestHash !== requestHash) {
      throw new ConflictException(
        'This Idempotency-Key was already used with different details',
      );
    }
    return stored.responseBody as unknown as ReviewCommentResponseDto;
  }

  // The audit writer cannot join the transaction; the change has happened by
  // now, so a failure is logged rather than reported as a failed request.
  private async audit(
    user: AuthenticatedUser,
    actionType: string,
    details: {
      id: string;
      previous: Record<string, unknown>;
      next: Record<string, unknown>;
      sourceIp?: string;
    },
  ): Promise<void> {
    try {
      await this.auditWriter.write({
        actorId: user.userId,
        actionType,
        affectedEntity: 'reviews',
        affectedRecordId: details.id,
        previousValue: details.previous,
        newValue: details.next,
        sourceIp: details.sourceIp,
        sessionId: user.sessionId,
        result: 'SUCCESS',
        correlationId: randomUUID(),
      });
    } catch (err) {
      this.logger.error(
        `Audit write failed for review ${details.id} (${actionType})`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }

  // Never the person who did it. A failure is logged, not reported.
  private async notify(
    user: AuthenticatedUser,
    recipientUserId: string,
    notice: { title: string; message: string; referenceId: string },
  ): Promise<void> {
    if (recipientUserId === user.userId) return;
    try {
      await this.notifications.publish({
        recipientUserId,
        category: 'PROJECT_UPDATE',
        title: notice.title,
        message: notice.message,
        referenceEntity: 'reviews',
        referenceId: notice.referenceId,
      });
    } catch (err) {
      this.logger.error(
        `Notification failed for review ${notice.referenceId}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }
}
