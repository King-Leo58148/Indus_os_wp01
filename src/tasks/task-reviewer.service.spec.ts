import {
  ForbiddenException,
  HttpException,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { TaskReviewerService } from './task-reviewer.service';

const now = new Date('2026-12-17T08:00:00Z');
const stored = {
  id: 'task-1',
  orgId: 'org-1',
  projectId: 'project-1',
  title: 'Write the report',
  assigneeId: 'assignee-1',
  reviewerId: 'old-reviewer',
  version: 3,
  deletedAt: null,
  priority: 'NONE',
  startDate: null,
  dueDate: null,
  createdAt: now,
  updatedAt: now,
  status: { id: 's1', name: 'In Progress', category: 'ACTIVE' },
};

const permissions = (...codes: string[]) => ({
  isAdmin: false,
  isMember: true,
  permissions: new Set(codes),
});

function setup() {
  const tx = {
    task: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ ...stored, reviewerId: 'new-reviewer', version: 4 }),
    },
    activityEvent: { create: jest.fn() },
  };
  const prisma = {
    task: { findFirst: jest.fn().mockResolvedValue(stored) },
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
  };
  const access = {
    resolve: jest.fn().mockResolvedValue(permissions('task.reviewer.change')),
    assignmentBlock: jest.fn().mockResolvedValue(null),
  };
  const audit = { write: jest.fn() };
  const notifications = { publish: jest.fn() };
  const service = new TaskReviewerService(
    prisma as never,
    access as never,
    audit,
    notifications,
  );
  return { service, prisma, tx, access, audit, notifications };
}

const user = { userId: 'user-1', roles: ['EMPLOYEE'], sessionId: 's-1' } as never;
const dto = { reviewerId: 'new-reviewer', reason: 'Handover' };
const opts = { ifMatch: '3' };
const statusOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 0,
    (err: HttpException) => err.getStatus(),
  );

describe('TaskReviewerService.change', () => {
  it('changes the reviewer, writes activity with the reason, then audit and notices', async () => {
    const { service, tx, audit, notifications } = setup();

    const result = await service.change(user, 'task-1', dto, { ...opts, sourceIp: 'ip' });

    expect(result).toMatchObject({ reviewerId: 'new-reviewer', version: 4 });
    expect(tx.task.updateMany).toHaveBeenCalledWith({
      where: { id: 'task-1', version: 3, deletedAt: null },
      data: { reviewerId: 'new-reviewer', version: { increment: 1 } },
    });
    expect(tx.activityEvent.create.mock.calls[0][0].data).toMatchObject({
      eventType: 'task.reviewer_changed',
      actorId: 'user-1',
      beforeJson: { reviewerId: 'old-reviewer', version: 3 },
      afterJson: { reviewerId: 'new-reviewer', version: 4 },
      metadata: { reason: 'Handover' },
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: 'TASK_REVIEWER_CHANGED',
        previousValue: { reviewerId: 'old-reviewer' },
        newValue: { reviewerId: 'new-reviewer', reason: 'Handover' },
        sourceIp: 'ip',
      }),
    );
    expect(notifications.publish).toHaveBeenCalledTimes(2);
    expect(notifications.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientUserId: 'new-reviewer',
        category: 'REVIEW_REQUEST',
        referenceEntity: 'tasks',
        referenceId: 'task-1',
      }),
    );
    expect(notifications.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientUserId: 'old-reviewer',
        category: 'PROJECT_UPDATE',
      }),
    );
  });

  describe('who may change it (T-03, T-04)', () => {
    it('lets whoever holds task.reviewer.change change it once work has started', async () => {
      const { service, tx } = setup();

      await service.change(user, 'task-1', dto, opts);

      expect(tx.task.updateMany).toHaveBeenCalled();
    });

    it('lets an admin change it without holding the permission', async () => {
      const { service, access, tx } = setup();
      access.resolve.mockResolvedValue({
        isAdmin: true,
        isMember: false,
        permissions: new Set(),
      });

      await service.change(user, 'task-1', dto, opts);

      expect(tx.task.updateMany).toHaveBeenCalled();
    });

    it('T-03: refuses a member with only task.update once work has started', async () => {
      const { service, access, prisma } = setup();
      access.resolve.mockResolvedValue(permissions('task.update', 'task.read'));

      await expect(service.change(user, 'task-1', dto, opts)).rejects.toThrow(
        ForbiddenException,
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it.each(['DONE', 'CLOSED'])(
      'treats a %s task as started too, so task.update is not enough',
      async (category) => {
        const { service, access, prisma } = setup();
        prisma.task.findFirst.mockResolvedValue({
          ...stored,
          status: { ...stored.status, category },
        });
        access.resolve.mockResolvedValue(permissions('task.update'));

        await expect(service.change(user, 'task-1', dto, opts)).rejects.toThrow(
          ForbiddenException,
        );
      },
    );

    it('lets task.update suffice before work starts (temporary default, Q9)', async () => {
      const { service, access, prisma, tx } = setup();
      prisma.task.findFirst.mockResolvedValue({
        ...stored,
        status: { ...stored.status, category: 'NOT_STARTED' },
      });
      access.resolve.mockResolvedValue(permissions('task.update'));

      await service.change(user, 'task-1', dto, opts);

      expect(tx.task.updateMany).toHaveBeenCalled();
    });

    it('still refuses someone with neither permission before work starts', async () => {
      const { service, access, prisma } = setup();
      prisma.task.findFirst.mockResolvedValue({
        ...stored,
        status: { ...stored.status, category: 'NOT_STARTED' },
      });
      access.resolve.mockResolvedValue(permissions('task.read'));

      await expect(service.change(user, 'task-1', dto, opts)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('answers 404 for a missing task, before any permission check', async () => {
      const { service, prisma, access } = setup();
      prisma.task.findFirst.mockResolvedValue(null);

      await expect(service.change(user, 'task-1', dto, opts)).rejects.toThrow(
        NotFoundException,
      );
      expect(access.resolve).not.toHaveBeenCalled();
    });

    it('checks the permission before the headers and the reason', async () => {
      const { service, access } = setup();
      access.resolve.mockResolvedValue(permissions());

      expect(
        await statusOf(service.change(user, 'task-1', { reviewerId: 'x' }, {})),
      ).toBe(403);
    });
  });

  describe('the reason (T-05)', () => {
    it.each([undefined, '', '   '])('answers 422 for the reason %p', async (reason) => {
      const { service, prisma } = setup();

      await expect(
        service.change(user, 'task-1', { reviewerId: 'new-reviewer', reason }, opts),
      ).rejects.toThrow(UnprocessableEntityException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('the new reviewer', () => {
    it('T-06: answers 422 when the reviewer is the assignee', async () => {
      const { service, prisma } = setup();

      await expect(
        service.change(user, 'task-1', { ...dto, reviewerId: 'assignee-1' }, opts),
      ).rejects.toThrow(UnprocessableEntityException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('answers 400 when that user is already the reviewer', async () => {
      const { service } = setup();

      await expect(
        service.change(user, 'task-1', { ...dto, reviewerId: 'old-reviewer' }, opts),
      ).rejects.toThrow(/already the reviewer/);
    });

    it.each([
      ['NOT_MEMBER', /member/],
      ['VIEWER', /viewer/],
    ])('answers 400 for someone who is %s', async (block, message) => {
      const { service, access } = setup();
      access.assignmentBlock.mockResolvedValue(block);

      await expect(service.change(user, 'task-1', dto, opts)).rejects.toThrow(message);
      expect(access.assignmentBlock).toHaveBeenCalledWith('new-reviewer', 'project-1');
    });

    it('lets a task with no assignee or reviewer take one', async () => {
      const { service, prisma, tx, notifications } = setup();
      prisma.task.findFirst.mockResolvedValue({
        ...stored,
        assigneeId: null,
        reviewerId: null,
      });

      await service.change(user, 'task-1', dto, opts);

      expect(tx.task.updateMany).toHaveBeenCalled();
      expect(notifications.publish).toHaveBeenCalledTimes(1);
    });
  });

  describe('versions', () => {
    it('answers 428 without If-Match, 400 for a malformed one, 409 for a stale one', async () => {
      const { service } = setup();

      expect(await statusOf(service.change(user, 'task-1', dto, {}))).toBe(428);
      expect(await statusOf(service.change(user, 'task-1', dto, { ifMatch: 'x' }))).toBe(
        400,
      );
      expect(await statusOf(service.change(user, 'task-1', dto, { ifMatch: '2' }))).toBe(
        409,
      );
    });

    it('answers 409 when the task changed between the read and the write', async () => {
      const { service, tx, audit, notifications } = setup();
      tx.task.updateMany.mockResolvedValue({ count: 0 });

      expect(await statusOf(service.change(user, 'task-1', dto, opts))).toBe(409);
      expect(tx.activityEvent.create).not.toHaveBeenCalled();
      expect(audit.write).not.toHaveBeenCalled();
      expect(notifications.publish).not.toHaveBeenCalled();
    });
  });

  describe('notices', () => {
    it('does not notify whoever made the change', async () => {
      const { service, notifications } = setup();
      const asNewReviewer = { ...(user as object), userId: 'new-reviewer' } as never;
      await service.change(asNewReviewer, 'task-1', dto, opts);
      const asOldReviewer = { ...(user as object), userId: 'old-reviewer' } as never;
      notifications.publish.mockClear();
      await service.change(asOldReviewer, 'task-1', dto, opts);

      expect(notifications.publish).toHaveBeenCalledTimes(1);
      expect(notifications.publish.mock.calls[0][0].recipientUserId).toBe('new-reviewer');
    });

    it('still reports success when a notice or the audit write fails', async () => {
      const { service, audit, notifications } = setup();
      audit.write.mockRejectedValue(new Error('audit down'));
      notifications.publish.mockRejectedValue(new Error('notifications down'));
      const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation();

      await expect(service.change(user, 'task-1', dto, opts)).resolves.toMatchObject({
        version: 4,
      });
      expect(logged).toHaveBeenCalledTimes(3);
      expect(notifications.publish).toHaveBeenCalledTimes(2);
      logged.mockRestore();
    });
  });
});
