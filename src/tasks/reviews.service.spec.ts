import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { encodeCursor } from './cursor';
import { ReviewsService } from './reviews.service';

const now = new Date('2026-12-17T08:00:00Z');
const taskRow = {
  id: 'task-1',
  orgId: 'org-1',
  projectId: 'project-1',
  title: 'Write the report',
  assigneeId: 'assignee-1',
  deletedAt: null,
};
const reviewRow = {
  id: '11111111-1111-4111-8111-111111111111',
  taskId: 'task-1',
  reviewType: 'TECHNICAL',
  reviewerId: 'reviewer-1',
  status: 'PENDING',
  summary: null,
  createdBy: 'user-1',
  createdAt: now,
  completedAt: null,
  completedBy: null,
};
// The hash the service stores for task-1, TECHNICAL, reviewer-1.
const HASH = createHash('sha256')
  .update(JSON.stringify(['task-1', 'TECHNICAL', 'reviewer-1']))
  .digest('hex');
const user = { userId: 'user-1', roles: ['EMPLOYEE'], sessionId: 's-1' } as never;
const dto = { reviewType: 'TECHNICAL', reviewerId: 'reviewer-1' } as never;

function setup() {
  const tx = {
    review: { create: jest.fn().mockResolvedValue(reviewRow) },
    activityEvent: { create: jest.fn() },
    idempotencyKey: { create: jest.fn() },
  };
  const prisma = {
    task: { findFirst: jest.fn().mockResolvedValue(taskRow) },
    review: {
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
    },
    idempotencyKey: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn((work: (client: typeof tx) => unknown) =>
      work(tx),
    ) as jest.Mock,
  };
  const access = {
    assertCan: jest.fn().mockResolvedValue(undefined),
    assignmentBlock: jest.fn().mockResolvedValue(null),
    readableProjectIds: jest.fn().mockResolvedValue(['project-1']),
  };
  const audit = { write: jest.fn() };
  const notifications = { publish: jest.fn() };
  const service = new ReviewsService(
    prisma as never,
    access as never,
    audit,
    notifications,
  );
  return { service, prisma, tx, access, audit, notifications };
}

describe('ReviewsService.create', () => {
  it('saves the review and its activity together, then audits and notifies', async () => {
    const { service, tx, access, audit, notifications } = setup();

    const result = await service.create(user, 'task-1', dto, { sourceIp: 'ip' });

    expect(access.assertCan).toHaveBeenCalledWith(user, 'project-1', 'review.create');
    expect(tx.review.create).toHaveBeenCalledWith({
      data: {
        taskId: 'task-1',
        reviewType: 'TECHNICAL',
        reviewerId: 'reviewer-1',
        createdBy: 'user-1',
      },
    });
    expect(tx.activityEvent.create.mock.calls[0][0].data).toMatchObject({
      entityType: 'task',
      entityId: 'task-1',
      eventType: 'task.review_requested',
      actorId: 'user-1',
      metadata: { reviewId: reviewRow.id },
    });
    expect(result).toMatchObject({
      id: reviewRow.id,
      status: 'PENDING',
      completedAt: null,
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'REVIEW_CREATED', sourceIp: 'ip' }),
    );
    expect(notifications.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientUserId: 'reviewer-1',
        category: 'REVIEW_REQUEST',
        referenceId: reviewRow.id,
      }),
    );
  });

  it('answers 404 for a missing task before any permission check', async () => {
    const { service, prisma, access } = setup();
    prisma.task.findFirst.mockResolvedValue(null);

    await expect(service.create(user, 'task-1', dto)).rejects.toThrow(NotFoundException);
    expect(access.assertCan).not.toHaveBeenCalled();
  });

  it('refuses a caller without review.create and writes nothing', async () => {
    const { service, access, prisma } = setup();
    access.assertCan.mockRejectedValue(new ForbiddenException());

    await expect(service.create(user, 'task-1', dto)).rejects.toThrow(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers 422 when the reviewer is the assignee', async () => {
    const { service, prisma } = setup();

    await expect(
      service.create(user, 'task-1', {
        ...(dto as object),
        reviewerId: 'assignee-1',
      } as never),
    ).rejects.toThrow(UnprocessableEntityException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ['NOT_MEMBER', /member/],
    ['VIEWER', /viewer/],
  ])('answers 400 for a reviewer who is %s', async (block, message) => {
    const { service, access } = setup();
    access.assignmentBlock.mockResolvedValue(block);

    await expect(service.create(user, 'task-1', dto)).rejects.toThrow(message);
  });

  it('does not notify someone who asked for their own review', async () => {
    const { service, notifications, tx } = setup();
    tx.review.create.mockResolvedValue({ ...reviewRow, reviewerId: 'user-1' });

    await service.create(user, 'task-1', {
      ...(dto as object),
      reviewerId: 'user-1',
    } as never);

    expect(notifications.publish).not.toHaveBeenCalled();
  });

  it('still succeeds when the audit write or the notification fails', async () => {
    const { service, audit, notifications } = setup();
    audit.write.mockRejectedValue(new Error('audit down'));
    notifications.publish.mockRejectedValue(new Error('notifications down'));
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation();

    await expect(service.create(user, 'task-1', dto)).resolves.toMatchObject({
      id: reviewRow.id,
    });
    expect(logged).toHaveBeenCalledTimes(2);
    logged.mockRestore();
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

    it('stores the key in the same transaction as the review', async () => {
      const { service, tx } = setup();

      await service.create(user, 'task-1', dto, { idempotencyKey: 'k1' });

      expect(tx.idempotencyKey.create.mock.calls[0][0].data).toMatchObject({
        userId: 'user-1',
        endpoint: 'POST /tasks/{id}/reviews',
        key: 'k1',
      });
    });

    it('replays the stored response without creating another review', async () => {
      const { service, prisma, audit } = setup();
      const stored = { id: 'stored-review' };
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
      expect(prisma.$transaction).not.toHaveBeenCalled();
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
      // The first lookup finds nothing; the second, after the race, finds the winner.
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

describe('ReviewsService reads', () => {
  const stored = { ...reviewRow, task: { projectId: 'project-1' } };

  it('findOne checks review.read in the review’s project', async () => {
    const { service, prisma, access } = setup();
    prisma.review.findFirst.mockResolvedValue(stored);

    await expect(service.findOne(user, reviewRow.id)).resolves.toMatchObject({
      id: reviewRow.id,
    });
    expect(access.assertCan).toHaveBeenCalledWith(user, 'project-1', 'review.read');
  });

  it('findOne answers 404 for a missing review, 403 without access', async () => {
    const { service, prisma, access } = setup();
    prisma.review.findFirst.mockResolvedValue(null);
    await expect(service.findOne(user, 'x')).rejects.toThrow(NotFoundException);

    prisma.review.findFirst.mockResolvedValue(stored);
    access.assertCan.mockRejectedValue(new ForbiddenException());
    await expect(service.findOne(user, reviewRow.id)).rejects.toThrow(ForbiddenException);
  });

  it('listForTask answers 404 for a missing task and 403 without review.read', async () => {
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
    expect(prisma.review.findMany).not.toHaveBeenCalled();
  });

  it('listForTask returns a next_cursor only when another page follows', async () => {
    const { service, prisma } = setup();
    const rows = [1, 2, 3].map((n) => ({
      ...reviewRow,
      id: `00000000-0000-4000-8000-00000000000${n}`,
    }));
    prisma.review.findMany.mockResolvedValue(rows);

    const first = await service.listForTask(user, 'task-1', { limit: 2 });
    expect(first.data).toHaveLength(2);
    expect(first.next_cursor).toBe(encodeCursor(rows[1].id));

    prisma.review.findMany.mockResolvedValue(rows.slice(0, 2));
    const last = await service.listForTask(user, 'task-1', { limit: 2 });
    expect(last.next_cursor).toBeNull();
  });

  it('rejects a malformed cursor, and one that is not a review of the task', async () => {
    const { service, prisma } = setup();
    await expect(
      service.listForTask(user, 'task-1', { cursor: 'garbage' }),
    ).rejects.toThrow(BadRequestException);

    prisma.review.findFirst.mockResolvedValue(null);
    await expect(
      service.listForTask(user, 'task-1', { cursor: encodeCursor(reviewRow.id) }),
    ).rejects.toThrow(BadRequestException);
  });

  it('list limits the query to the projects the caller can read (AND, never replaced)', async () => {
    const { service, prisma } = setup();

    await service.list(user, { reviewerId: 'reviewer-1', status: 'PENDING' } as never);

    const where = prisma.review.findMany.mock.calls[0][0].where;
    expect(where.AND).toEqual([{ task: { projectId: { in: ['project-1'] } } }]);
    expect(where).toMatchObject({ reviewerId: 'reviewer-1', status: 'PENDING' });
    expect(where.task).toEqual({ deletedAt: null, project: { deletedAt: null } });
  });

  it('list returns nothing, without querying, for a user with no readable project', async () => {
    const { service, prisma, access } = setup();
    access.readableProjectIds.mockResolvedValue([]);

    await expect(service.list(user, {})).resolves.toEqual({
      data: [],
      next_cursor: null,
    });
    expect(prisma.review.findMany).not.toHaveBeenCalled();
  });

  it('list does not restrict an admin to a project list', async () => {
    const { service, prisma, access } = setup();
    access.readableProjectIds.mockResolvedValue('all');

    await service.list(user, {});

    expect(prisma.review.findMany.mock.calls[0][0].where.AND).toEqual([{}]);
  });
});
