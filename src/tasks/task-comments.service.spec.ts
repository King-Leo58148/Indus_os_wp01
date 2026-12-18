import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { encodeCursor } from './cursor';
import { TaskCommentsService } from './task-comments.service';

const now = new Date('2026-12-17T08:00:00Z');
const taskRow = {
  id: 'task-1',
  orgId: 'org-1',
  projectId: 'project-1',
  deletedAt: null,
};
const commentRow = {
  id: '11111111-1111-4111-8111-111111111111',
  taskId: 'task-1',
  parentId: null,
  authorId: 'user-1',
  body: 'Looks good',
  createdAt: now,
  editedAt: null,
};
const HASH = createHash('sha256')
  .update(JSON.stringify(['task-1', 'Looks good', null]))
  .digest('hex');
const user = { userId: 'user-1', roles: ['EMPLOYEE'], sessionId: 's-1' } as never;
const dto = { body: 'Looks good' } as never;

function setup() {
  const tx = {
    taskComment: { create: jest.fn().mockResolvedValue(commentRow) },
    activityEvent: { create: jest.fn() },
    idempotencyKey: { create: jest.fn() },
  };
  const prisma = {
    task: { findFirst: jest.fn().mockResolvedValue(taskRow) },
    taskComment: {
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn(),
    },
    idempotencyKey: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn((work: (client: typeof tx) => unknown) =>
      work(tx),
    ) as jest.Mock,
  };
  const access = { assertCan: jest.fn().mockResolvedValue(undefined) };
  const audit = { write: jest.fn() };
  const service = new TaskCommentsService(prisma as never, access as never, audit);
  return { service, prisma, tx, access, audit };
}

describe('TaskCommentsService.create', () => {
  it('saves the comment and its activity together, then audits', async () => {
    const { service, tx, access, audit } = setup();

    const result = await service.create(user, 'task-1', dto, { sourceIp: 'ip' });

    expect(access.assertCan).toHaveBeenCalledWith(
      user,
      'project-1',
      'task.comment.create',
    );
    expect(tx.taskComment.create).toHaveBeenCalledWith({
      data: { taskId: 'task-1', parentId: null, authorId: 'user-1', body: 'Looks good' },
    });
    expect(tx.activityEvent.create.mock.calls[0][0].data).toMatchObject({
      entityType: 'task',
      entityId: 'task-1',
      eventType: 'task.comment_created',
      actorId: 'user-1',
      metadata: { commentId: commentRow.id },
    });
    expect(result).toMatchObject({ id: commentRow.id, body: 'Looks good' });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'TASK_COMMENT_CREATED', sourceIp: 'ip' }),
    );
  });

  it('answers 404 for a missing task before any permission check', async () => {
    const { service, prisma, access } = setup();
    prisma.task.findFirst.mockResolvedValue(null);

    await expect(service.create(user, 'task-1', dto)).rejects.toThrow(NotFoundException);
    expect(access.assertCan).not.toHaveBeenCalled();
  });

  it('refuses a caller without task.comment.create and writes nothing', async () => {
    const { service, access, prisma } = setup();
    access.assertCan.mockRejectedValue(new ForbiddenException());

    await expect(service.create(user, 'task-1', dto)).rejects.toThrow(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('accepts a reply once its parentId is confirmed on this task', async () => {
    const { service, prisma, tx } = setup();
    prisma.taskComment.findFirst.mockResolvedValue({ id: 'parent-1' });

    await service.create(user, 'task-1', {
      body: 'Me too',
      parentId: 'parent-1',
    } as never);

    expect(prisma.taskComment.findFirst).toHaveBeenCalledWith({
      where: { id: 'parent-1', taskId: 'task-1', deletedAt: null },
    });
    expect(tx.taskComment.create).toHaveBeenCalledWith({
      data: {
        taskId: 'task-1',
        parentId: 'parent-1',
        authorId: 'user-1',
        body: 'Me too',
      },
    });
  });

  it('answers 400 for a parentId that is not a comment on this task', async () => {
    const { service, prisma } = setup();
    prisma.taskComment.findFirst.mockResolvedValue(null);

    await expect(
      service.create(user, 'task-1', {
        body: 'Me too',
        parentId: 'elsewhere-1',
      } as never),
    ).rejects.toThrow(BadRequestException);
  });

  describe('Idempotency-Key', () => {
    it.each(['', 'x'.repeat(101)])(
      'answers 400 for the key of length %#',
      async (key) => {
        const { service } = setup();

        await expect(
          service.create(user, 'task-1', dto, { idempotencyKey: key }),
        ).rejects.toThrow(BadRequestException);
      },
    );

    it('stores the key in the same transaction as the comment', async () => {
      const { service, tx } = setup();

      await service.create(user, 'task-1', dto, { idempotencyKey: 'k1' });

      expect(tx.idempotencyKey.create.mock.calls[0][0].data).toMatchObject({
        userId: 'user-1',
        endpoint: 'POST /tasks/{id}/comments',
        key: 'k1',
      });
    });

    it('replays the stored response without creating another comment', async () => {
      const { service, prisma, audit } = setup();
      const stored = { id: 'stored-comment' };
      prisma.idempotencyKey.findUnique.mockResolvedValue({
        requestHash: HASH,
        responseBody: stored,
      });

      await expect(
        service.create(user, 'task-1', dto, { idempotencyKey: 'k1' }),
      ).resolves.toEqual(stored);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(audit.write).not.toHaveBeenCalled();
    });

    it('answers 409 when the key was used with different details', async () => {
      const { service, prisma } = setup();
      prisma.idempotencyKey.findUnique.mockResolvedValue({
        requestHash: 'something-else',
        responseBody: {},
      });

      await expect(
        service.create(user, 'task-1', dto, { idempotencyKey: 'k1' }),
      ).rejects.toThrow(ConflictException);
    });

    it('returns the winner’s response when two copies race on the key', async () => {
      const { service, prisma } = setup();
      const winner = { id: 'winner' };
      prisma.$transaction.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('duplicate', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );
      prisma.idempotencyKey.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ requestHash: HASH, responseBody: winner });

      await expect(
        service.create(user, 'task-1', dto, { idempotencyKey: 'k1' }),
      ).resolves.toEqual(winner);
    });

    it('rethrows other database errors', async () => {
      const { service, prisma } = setup();
      prisma.$transaction.mockRejectedValue(new Error('database down'));

      await expect(
        service.create(user, 'task-1', dto, { idempotencyKey: 'k1' }),
      ).rejects.toThrow('database down');
    });
  });
});

describe('TaskCommentsService.listForTask', () => {
  it('answers 404 for a missing task and 403 without task.comment.read', async () => {
    const { service, prisma, access } = setup();
    prisma.task.findFirst.mockResolvedValue(null);
    await expect(service.listForTask(user, 'task-1', {})).rejects.toThrow(
      NotFoundException,
    );

    prisma.task.findFirst.mockResolvedValue(taskRow);
    access.assertCan.mockRejectedValue(new ForbiddenException());
    await expect(service.listForTask(user, 'task-1', {})).rejects.toThrow(
      ForbiddenException,
    );
    expect(prisma.taskComment.findMany).not.toHaveBeenCalled();
  });

  it('orders oldest first and returns a next_cursor only when another page follows', async () => {
    const { service, prisma } = setup();
    const rows = [1, 2, 3].map((n) => ({
      ...commentRow,
      id: `00000000-0000-4000-8000-00000000000${n}`,
    }));
    prisma.taskComment.findMany.mockResolvedValue(rows);

    const first = await service.listForTask(user, 'task-1', { limit: 2 });
    expect(prisma.taskComment.findMany.mock.calls[0][0].orderBy).toEqual([
      { createdAt: 'asc' },
      { id: 'asc' },
    ]);
    expect(first.data).toHaveLength(2);
    expect(first.next_cursor).toBe(encodeCursor(rows[1].id));

    prisma.taskComment.findMany.mockResolvedValue(rows.slice(0, 2));
    const last = await service.listForTask(user, 'task-1', { limit: 2 });
    expect(last.next_cursor).toBeNull();
  });

  it('excludes soft-deleted comments', async () => {
    const { service, prisma } = setup();

    await service.listForTask(user, 'task-1', {});

    expect(prisma.taskComment.findMany.mock.calls[0][0].where).toMatchObject({
      taskId: 'task-1',
      deletedAt: null,
    });
  });

  it('rejects a malformed cursor, and one that is not a comment of the task', async () => {
    const { service, prisma } = setup();
    await expect(
      service.listForTask(user, 'task-1', { cursor: 'garbage' }),
    ).rejects.toThrow(BadRequestException);

    prisma.taskComment.findFirst.mockResolvedValue(null);
    await expect(
      service.listForTask(user, 'task-1', { cursor: encodeCursor(commentRow.id) }),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('TaskCommentsService.update', () => {
  it('lets the author edit their own comment', async () => {
    const { service, prisma, access, audit } = setup();
    prisma.taskComment.findFirst.mockResolvedValue({ ...commentRow, task: taskRow });
    prisma.taskComment.update.mockResolvedValue({ ...commentRow, body: 'Edited' });

    const result = await service.update(
      user,
      'task-1',
      commentRow.id,
      { body: 'Edited' } as never,
      'ip',
    );

    expect(access.assertCan).toHaveBeenCalledWith(
      user,
      'project-1',
      'task.comment.edit.own',
    );
    expect(prisma.taskComment.update).toHaveBeenCalledWith({
      where: { id: commentRow.id },
      data: { body: 'Edited', editedAt: expect.any(Date) },
    });
    expect(result.body).toBe('Edited');
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'TASK_COMMENT_UPDATED' }),
    );
  });

  it('refuses to edit someone else’s comment, whatever role they hold, without checking the permission', async () => {
    const { service, prisma, access } = setup();
    prisma.taskComment.findFirst.mockResolvedValue({
      ...commentRow,
      authorId: 'someone-else',
      task: taskRow,
    });

    await expect(
      service.update(user, 'task-1', commentRow.id, { body: 'Edited' } as never),
    ).rejects.toThrow(ForbiddenException);
    expect(access.assertCan).not.toHaveBeenCalled();
  });

  it('answers 404 for a missing comment, or one on a deleted task', async () => {
    const { service, prisma } = setup();
    prisma.taskComment.findFirst.mockResolvedValue(null);
    await expect(
      service.update(user, 'task-1', 'missing', { body: 'x' } as never),
    ).rejects.toThrow(NotFoundException);

    prisma.taskComment.findFirst.mockResolvedValue({
      ...commentRow,
      task: { ...taskRow, deletedAt: now },
    });
    await expect(
      service.update(user, 'task-1', commentRow.id, { body: 'x' } as never),
    ).rejects.toThrow(NotFoundException);
  });
});

describe('TaskCommentsService.remove', () => {
  it('lets the author delete their own comment under delete.own', async () => {
    const { service, prisma, access } = setup();
    prisma.taskComment.findFirst.mockResolvedValue({ ...commentRow, task: taskRow });

    await service.remove(user, 'task-1', commentRow.id, 'ip');

    expect(access.assertCan).toHaveBeenCalledWith(
      user,
      'project-1',
      'task.comment.delete.own',
    );
    expect(prisma.taskComment.update).toHaveBeenCalledWith({
      where: { id: commentRow.id },
      data: { deletedAt: expect.any(Date) },
    });
  });

  it('checks delete.any for someone else’s comment', async () => {
    const { service, prisma, access } = setup();
    prisma.taskComment.findFirst.mockResolvedValue({
      ...commentRow,
      authorId: 'someone-else',
      task: taskRow,
    });

    await service.remove(user, 'task-1', commentRow.id);

    expect(access.assertCan).toHaveBeenCalledWith(
      user,
      'project-1',
      'task.comment.delete.any',
    );
  });

  it('answers 404 for a missing comment', async () => {
    const { service, prisma } = setup();
    prisma.taskComment.findFirst.mockResolvedValue(null);

    await expect(service.remove(user, 'task-1', 'missing')).rejects.toThrow(
      NotFoundException,
    );
  });
});
