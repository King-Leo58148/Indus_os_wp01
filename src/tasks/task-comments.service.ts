import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { IAuditWriter } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { decodeCursor, encodeCursor } from './cursor';
import {
  CreateTaskCommentDto,
  ListTaskCommentsQueryDto,
  TaskCommentPageDto,
  TaskCommentResponseDto,
  UpdateTaskCommentDto,
} from './dto/task-comments.dto';
import { toTaskComment } from './task-comment.mapper';

const CREATE_ENDPOINT = 'POST /tasks/{id}/comments';
const MAX_KEY_LENGTH = 100;
const DEFAULT_LIMIT = 50;

export interface CreateTaskCommentOptions {
  idempotencyKey?: string;
  sourceIp?: string;
}

/**
 * Comments on a task, threaded one level via parentId. There is no
 * task.comment.edit.any or task.comment.delete.any-for-editing permission in
 * the matrix, so editing is always author-only; deleting may be done by a
 * lead under task.comment.delete.any.
 */
@Injectable()
export class TaskCommentsService {
  private readonly logger = new Logger(TaskCommentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
  ) {}

  async create(
    user: AuthenticatedUser,
    taskId: string,
    dto: CreateTaskCommentDto,
    { idempotencyKey, sourceIp }: CreateTaskCommentOptions = {},
  ): Promise<TaskCommentResponseDto> {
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
    await this.access.assertCan(user, task.projectId, 'task.comment.create');

    if (dto.parentId) {
      const parent = await this.prisma.taskComment.findFirst({
        where: { id: dto.parentId, taskId, deletedAt: null },
      });
      if (!parent) {
        throw new BadRequestException(
          'parentId must be an existing comment on this task',
        );
      }
    }

    const requestHash = createHash('sha256')
      .update(JSON.stringify([taskId, dto.body, dto.parentId ?? null]))
      .digest('hex');
    if (idempotencyKey) {
      const earlier = await this.replay(user.userId, idempotencyKey, requestHash);
      if (earlier) return earlier;
    }

    let created: TaskCommentResponseDto;
    try {
      created = await this.prisma.$transaction(async (tx) => {
        const row = await tx.taskComment.create({
          data: {
            taskId,
            parentId: dto.parentId ?? null,
            authorId: user.userId,
            body: dto.body,
          },
        });
        const response = toTaskComment(row);
        await tx.activityEvent.create({
          data: {
            orgId: task.orgId,
            entityType: 'task',
            entityId: taskId,
            actorId: user.userId,
            eventType: 'task.comment_created',
            afterJson: response as unknown as Prisma.InputJsonObject,
            metadata: { commentId: row.id },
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

    await this.audit(
      user,
      'TASK_COMMENT_CREATED',
      created.id,
      undefined,
      created as unknown as Record<string, unknown>,
      sourceIp,
    );
    return created;
  }

  async listForTask(
    user: AuthenticatedUser,
    taskId: string,
    query: ListTaskCommentsQueryDto,
  ): Promise<TaskCommentPageDto> {
    const limit = query.limit ?? DEFAULT_LIMIT;
    const after = query.cursor ? decodeCursor(query.cursor) : undefined;
    const task = await this.prisma.task.findFirst({
      where: { id: taskId, deletedAt: null },
      select: { projectId: true },
    });
    if (!task) {
      throw new NotFoundException('Task not found');
    }
    await this.access.assertCan(user, task.projectId, 'task.comment.read');

    if (after) {
      // The cursor must name a comment of this task, so it cannot probe others.
      const known = await this.prisma.taskComment.findFirst({
        where: { id: after, taskId },
        select: { id: true },
      });
      if (!known) throw new BadRequestException('Invalid cursor');
    }

    const rows = await this.prisma.taskComment.findMany({
      where: {
        taskId,
        deletedAt: null,
        // The cursor row is where the last page ended.
        NOT: after ? { id: after } : undefined,
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit + 1,
      ...(after ? { cursor: { id: after } } : {}),
    });
    const page = rows.slice(0, limit);
    return {
      data: page.map(toTaskComment),
      next_cursor: rows.length > limit ? encodeCursor(page[page.length - 1].id) : null,
    };
  }

  async update(
    user: AuthenticatedUser,
    taskId: string,
    commentId: string,
    dto: UpdateTaskCommentDto,
    sourceIp?: string,
  ): Promise<TaskCommentResponseDto> {
    const { comment, task } = await this.findOwned(taskId, commentId);
    // No task.comment.edit.any exists in the matrix: only the author may ever
    // edit, whatever role they hold.
    if (comment.authorId !== user.userId) {
      throw new ForbiddenException('Only the comment author may edit it');
    }
    await this.access.assertCan(user, task.projectId, 'task.comment.edit.own');

    const row = await this.prisma.taskComment.update({
      where: { id: commentId },
      data: { body: dto.body, editedAt: new Date() },
    });
    const response = toTaskComment(row);
    await this.audit(
      user,
      'TASK_COMMENT_UPDATED',
      commentId,
      { body: comment.body },
      { body: response.body },
      sourceIp,
    );
    return response;
  }

  async remove(
    user: AuthenticatedUser,
    taskId: string,
    commentId: string,
    sourceIp?: string,
  ): Promise<void> {
    const { comment, task } = await this.findOwned(taskId, commentId);
    await this.access.assertCan(
      user,
      task.projectId,
      comment.authorId === user.userId
        ? 'task.comment.delete.own'
        : 'task.comment.delete.any',
    );

    await this.prisma.taskComment.update({
      where: { id: commentId },
      data: { deletedAt: new Date() },
    });
    await this.audit(
      user,
      'TASK_COMMENT_DELETED',
      commentId,
      { body: comment.body },
      undefined,
      sourceIp,
    );
  }

  private async findOwned(
    taskId: string,
    commentId: string,
  ): Promise<{
    comment: { id: string; authorId: string; body: string };
    task: { projectId: string };
  }> {
    const comment = await this.prisma.taskComment.findFirst({
      where: { id: commentId, taskId, deletedAt: null },
      include: { task: { select: { projectId: true, deletedAt: true } } },
    });
    if (!comment || comment.task.deletedAt) {
      throw new NotFoundException('Comment not found');
    }
    return { comment, task: comment.task };
  }

  private async replay(
    userId: string,
    key: string,
    requestHash: string,
  ): Promise<TaskCommentResponseDto | null> {
    const stored = await this.prisma.idempotencyKey.findUnique({
      where: { userId_endpoint_key: { userId, endpoint: CREATE_ENDPOINT, key } },
    });
    if (!stored) return null;
    if (stored.requestHash !== requestHash) {
      throw new ConflictException(
        'This Idempotency-Key was already used with different details',
      );
    }
    return stored.responseBody as unknown as TaskCommentResponseDto;
  }

  // The audit writer cannot join the transaction, and a delete/update already
  // happened by now, so a failure here is logged rather than reported.
  private async audit(
    user: AuthenticatedUser,
    actionType: string,
    commentId: string,
    previousValue: Record<string, unknown> | undefined,
    newValue: Record<string, unknown> | undefined,
    sourceIp?: string,
  ): Promise<void> {
    try {
      await this.auditWriter.write({
        actorId: user.userId,
        actionType,
        affectedEntity: 'task_comments',
        affectedRecordId: commentId,
        previousValue,
        newValue,
        sourceIp,
        sessionId: user.sessionId,
        result: 'SUCCESS',
        correlationId: randomUUID(),
      });
    } catch (err) {
      this.logger.error(
        `Audit write failed for ${actionType} on comment ${commentId}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }
}
