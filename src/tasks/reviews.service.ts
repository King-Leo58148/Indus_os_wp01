import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { IAuditWriter, INotificationPublisher } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { decodeCursor, encodeCursor } from './cursor';
import {
  CreateReviewDto,
  ListReviewsQueryDto,
  ListTaskReviewsQueryDto,
  ReviewPageDto,
  ReviewResponseDto,
} from './dto/reviews.dto';
import { toReview } from './review.mapper';

const CREATE_ENDPOINT = 'POST /tasks/{id}/reviews';
const MAX_KEY_LENGTH = 100;
const DEFAULT_LIMIT = 50;

export interface CreateReviewOptions {
  idempotencyKey?: string;
  sourceIp?: string;
}

/** Create and read reviews. Completing and commenting come in a later step. */
@Injectable()
export class ReviewsService {
  private readonly logger = new Logger(ReviewsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
    @Inject(CONTRACTS_TOKENS.NOTIFICATION_PUBLISHER)
    private readonly notifications: INotificationPublisher,
  ) {}

  async create(
    user: AuthenticatedUser,
    taskId: string,
    dto: CreateReviewDto,
    { idempotencyKey, sourceIp }: CreateReviewOptions = {},
  ): Promise<ReviewResponseDto> {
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
    });
    if (!task) {
      throw new NotFoundException('Task not found');
    }
    // Permission comes first, so a repeat is refused once access is lost.
    await this.access.assertCan(user, task.projectId, 'review.create');

    const requestHash = createHash('sha256')
      .update(JSON.stringify([taskId, dto.reviewType, dto.reviewerId]))
      .digest('hex');
    if (idempotencyKey) {
      const earlier = await this.replay(user.userId, idempotencyKey, requestHash);
      if (earlier) return earlier;
    }

    if (dto.reviewerId === task.assigneeId) {
      throw new UnprocessableEntityException('The reviewer cannot be the assignee');
    }
    const block = await this.access.assignmentBlock(dto.reviewerId, task.projectId);
    if (block === 'NOT_MEMBER') {
      throw new BadRequestException('reviewerId must be a member of the project');
    }
    if (block === 'VIEWER') {
      throw new BadRequestException('reviewerId cannot be a viewer');
    }

    let created: ReviewResponseDto;
    try {
      created = await this.prisma.$transaction(async (tx) => {
        const row = await tx.review.create({
          data: {
            taskId,
            reviewType: dto.reviewType,
            reviewerId: dto.reviewerId,
            createdBy: user.userId,
          },
        });
        const response = toReview(row);
        await tx.activityEvent.create({
          data: {
            orgId: task.orgId,
            entityType: 'task',
            entityId: taskId,
            actorId: user.userId,
            eventType: 'task.review_requested',
            afterJson: response as unknown as Prisma.InputJsonObject,
            metadata: { reviewId: row.id },
          },
        });
        if (idempotencyKey) {
          await tx.idempotencyKey.create({
            data: {
              userId: user.userId,
              endpoint: CREATE_ENDPOINT,
              key: idempotencyKey,
              requestHash,
              responseBody: response as unknown as Prisma.InputJsonObject,
            },
          });
        }
        return response;
      });
    } catch (err) {
      // Two copies of one request arrived together and the other one won. The
      // whole transaction was rolled back, so return what the winner stored.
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

    await this.audit(user, created, sourceIp);
    await this.notify(user, created, task.title);
    return created;
  }

  async findOne(user: AuthenticatedUser, id: string): Promise<ReviewResponseDto> {
    const review = await this.prisma.review.findFirst({
      where: { id, task: { deletedAt: null, project: { deletedAt: null } } },
      include: { task: { select: { projectId: true } } },
    });
    if (!review) {
      throw new NotFoundException('Review not found');
    }
    await this.access.assertCan(user, review.task.projectId, 'review.read');
    return toReview(review);
  }

  async listForTask(
    user: AuthenticatedUser,
    taskId: string,
    query: ListTaskReviewsQueryDto,
  ): Promise<ReviewPageDto> {
    const after = query.cursor ? decodeCursor(query.cursor) : undefined;
    const task = await this.prisma.task.findFirst({
      where: { id: taskId, deletedAt: null },
      select: { projectId: true },
    });
    if (!task) {
      throw new NotFoundException('Task not found');
    }
    await this.access.assertCan(user, task.projectId, 'review.read');
    if (after) {
      // The cursor must name a review of this task, so it cannot probe others.
      const known = await this.prisma.review.findFirst({
        where: { id: after, taskId },
        select: { id: true },
      });
      if (!known) throw new BadRequestException('Invalid cursor');
    }
    return this.page({ taskId }, query.limit ?? DEFAULT_LIMIT, after);
  }

  /** Reviews on tasks in the projects the caller may read. Elsewhere there are none. */
  async list(
    user: AuthenticatedUser,
    query: ListReviewsQueryDto,
  ): Promise<ReviewPageDto> {
    const limit = query.limit ?? DEFAULT_LIMIT;
    const after = query.cursor ? decodeCursor(query.cursor) : undefined;

    // review.read and task.read are granted to the same roles (matrix section 3).
    const readable = await this.access.readableProjectIds(user);
    const nothing = { data: [], next_cursor: null };
    if (readable !== 'all' && readable.length === 0) return nothing;
    const readableOnly: Prisma.ReviewWhereInput =
      readable === 'all' ? {} : { task: { projectId: { in: readable } } };

    if (after) {
      const known = await this.prisma.review.findFirst({
        where: { id: after, ...readableOnly },
        select: { id: true },
      });
      if (!known) throw new BadRequestException('Invalid cursor');
    }
    return this.page(
      {
        AND: [readableOnly],
        reviewerId: query.reviewerId,
        status: query.status,
      },
      limit,
      after,
    );
  }

  private async page(
    where: Prisma.ReviewWhereInput,
    limit: number,
    after?: string,
  ): Promise<ReviewPageDto> {
    const rows = await this.prisma.review.findMany({
      where: {
        ...where,
        task: { deletedAt: null, project: { deletedAt: null } },
        // The cursor row is where the last page ended. (`skip: 1` would drop a
        // row whenever that one has since been filtered out.)
        NOT: after ? { id: after } : undefined,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(after ? { cursor: { id: after } } : {}),
    });
    const page = rows.slice(0, limit);
    return {
      data: page.map(toReview),
      next_cursor: rows.length > limit ? encodeCursor(page[page.length - 1].id) : null,
    };
  }

  private async replay(
    userId: string,
    key: string,
    requestHash: string,
  ): Promise<ReviewResponseDto | null> {
    const stored = await this.prisma.idempotencyKey.findUnique({
      where: { userId_endpoint_key: { userId, endpoint: CREATE_ENDPOINT, key } },
    });
    if (!stored) return null;
    if (stored.requestHash !== requestHash) {
      throw new ConflictException(
        'This Idempotency-Key was already used with different details',
      );
    }
    return stored.responseBody as unknown as ReviewResponseDto;
  }

  // The audit writer cannot join the transaction. The review already exists by
  // now, so a failure here is logged rather than reported as a failed request.
  private async audit(
    user: AuthenticatedUser,
    review: ReviewResponseDto,
    sourceIp?: string,
  ): Promise<void> {
    try {
      await this.auditWriter.write({
        actorId: user.userId,
        actionType: 'REVIEW_CREATED',
        affectedEntity: 'reviews',
        affectedRecordId: review.id,
        newValue: review as unknown as Record<string, unknown>,
        sourceIp,
        sessionId: user.sessionId,
        result: 'SUCCESS',
        correlationId: randomUUID(),
      });
    } catch (err) {
      this.logger.error(
        `Audit write failed for created review ${review.id}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }

  // The reviewer is asked to review, unless they asked for it themselves. A
  // failure is logged, not reported: the review exists.
  private async notify(
    user: AuthenticatedUser,
    review: ReviewResponseDto,
    taskTitle: string,
  ): Promise<void> {
    if (review.reviewerId === user.userId) return;
    try {
      await this.notifications.publish({
        recipientUserId: review.reviewerId,
        category: 'REVIEW_REQUEST',
        title: 'A review was requested from you',
        message: `You were asked to do a ${review.reviewType} review of "${taskTitle}".`,
        referenceEntity: 'reviews',
        referenceId: review.id,
      });
    } catch (err) {
      this.logger.error(
        `Notification failed for created review ${review.id}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }
}
