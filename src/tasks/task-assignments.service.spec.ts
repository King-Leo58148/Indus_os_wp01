import {
  BadRequestException,
  ForbiddenException,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { TaskAssignmentsService, recordAssignment } from './task-assignments.service';

const now = new Date('2026-12-18T10:00:00Z');
const stored = {
  id: 'task-1',
  orgId: 'org-1',
  projectId: 'project-1',
  assigneeId: 'old-1',
  reviewerId: 'reviewer-1',
  version: 3,
  priority: 'NONE',
  startDate: null,
  dueDate: null,
  createdAt: now,
  updatedAt: now,
  status: { id: 's1', name: 'In Progress', category: 'ACTIVE' },
};
const assignment = {
  id: 'a-1',
  taskId: 'task-1',
  previousAssigneeId: 'old-1',
  assigneeId: 'new-1',
  assignedBy: 'user-1',
  reason: 'Leave',
  via: 'assignment',
  assignedAt: now,
};

function setup() {
  const tx = {
    task: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ ...stored, assigneeId: 'new-1', version: 4 }),
    },
    taskAssignment: { create: jest.fn().mockResolvedValue(assignment) },
    activityEvent: { create: jest.fn() },
  };
  const prisma = {
    task: { findFirst: jest.fn().mockResolvedValue(stored) },
    taskAssignment: { findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
  };
  const access = {
    assertCan: jest.fn(),
    assignmentBlock: jest.fn().mockResolvedValue(null),
  };
  const audit = { write: jest.fn() };
  const eventBus = { emit: jest.fn() };
  const service = new TaskAssignmentsService(
    prisma as never,
    access as never,
    audit,
    eventBus,
  );
  return { service, prisma, tx, access, audit, eventBus };
}

const user = { userId: 'user-1', roles: ['EMPLOYEE'], sessionId: 's-1' } as never;
const dto = { assigneeId: 'new-1', reason: ' Leave ' };
const opts = { ifMatch: '3' };

describe('TaskAssignmentsService.assign', () => {
  it('changes the assignee, adds the history row and the activity together, then audits', async () => {
    const { service, tx, access, audit } = setup();

    const res = await service.assign(user, 'task-1', dto, opts);

    expect(access.assertCan).toHaveBeenCalledWith(user, 'project-1', 'task.assign');
    expect(tx.task.updateMany).toHaveBeenCalledWith({
      where: { id: 'task-1', version: 3, deletedAt: null },
      data: { assigneeId: 'new-1', version: { increment: 1 } },
    });
    expect(tx.taskAssignment.create).toHaveBeenCalledWith({
      data: {
        taskId: 'task-1',
        previousAssigneeId: 'old-1',
        assigneeId: 'new-1',
        assignedBy: 'user-1',
        reason: 'Leave',
        via: 'assignment',
      },
    });
    expect(tx.activityEvent.create.mock.calls[0][0].data).toMatchObject({
      eventType: 'task.assigned',
      metadata: { reason: 'Leave', assignmentId: 'a-1' },
    });
    expect(res).toMatchObject({ id: 'a-1', via: 'assignment', task: { version: 4 } });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: 'TASK_ASSIGNED',
        affectedRecordId: 'task-1',
      }),
    );
  });

  it('emits task.assigned after the change, keyed by the assignment', async () => {
    const { service, eventBus, audit } = setup();

    await service.assign(user, 'task-1', dto, opts);

    expect(eventBus.emit).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventName: 'task.assigned',
        recordId: 'task-1',
        actorId: 'user-1',
        idempotencyKey: 'task.assigned:a-1',
        orgId: 'org-1',
        schemaVersion: '1.0',
        payload: {
          taskId: 'task-1',
          assigneeId: 'new-1',
          previousAssigneeId: 'old-1',
          assignmentId: 'a-1',
          via: 'assignment',
        },
      }),
    );
    // After the audit entry, as for task.cancelled and task.reopened.
    expect(audit.write.mock.invocationCallOrder[0]).toBeLessThan(
      eventBus.emit.mock.invocationCallOrder[0],
    );
  });

  it('emits even when the actor assigns the task to themselves', async () => {
    // Whether the assignee is then notified about their own action is
    // Developer 1's decision, in the notification subscriber.
    const { service, eventBus, tx } = setup();
    tx.taskAssignment.create.mockResolvedValue({ ...assignment, assigneeId: 'user-1' });
    await service.assign(user, 'task-1', { assigneeId: 'user-1', reason: 'Mine' }, opts);
    expect(eventBus.emit.mock.calls[0][0]).toMatchObject({
      actorId: 'user-1',
      payload: { assigneeId: 'user-1' },
    });
  });

  it('logs a failed emit instead of failing the change', async () => {
    const { service, eventBus } = setup();
    eventBus.emit.mockRejectedValue(new Error('bus down'));
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await expect(service.assign(user, 'task-1', dto, opts)).resolves.toMatchObject({
      id: 'a-1',
    });
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it('checks permission before anything else, and answers 404 for a missing task', async () => {
    const { service, access, prisma } = setup();
    access.assertCan.mockRejectedValue(new ForbiddenException());
    await expect(service.assign(user, 'task-1', dto, {})).rejects.toThrow(
      ForbiddenException,
    );
    prisma.task.findFirst.mockResolvedValue(null);
    await expect(service.assign(user, 'task-1', dto, opts)).rejects.toThrow(
      NotFoundException,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ['no reason', { assigneeId: 'new-1' }, UnprocessableEntityException],
    [
      'a blank reason',
      { assigneeId: 'new-1', reason: '  ' },
      UnprocessableEntityException,
    ],
    [
      'the reviewer',
      { assigneeId: 'reviewer-1', reason: 'x' },
      UnprocessableEntityException,
    ],
    ['the current assignee', { assigneeId: 'old-1', reason: 'x' }, BadRequestException],
  ])('refuses %s, writing nothing', async (_n, body, error) => {
    const { service, prisma, eventBus } = setup();
    await expect(service.assign(user, 'task-1', body, opts)).rejects.toThrow(error);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it.each(['NOT_MEMBER', 'VIEWER'])(
    'refuses an assignee who is %s (400)',
    async (block) => {
      const { service, access, prisma } = setup();
      access.assignmentBlock.mockResolvedValue(block);
      await expect(service.assign(user, 'task-1', dto, opts)).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it('answers 409 when the task changed, before or during the write', async () => {
    const stale = setup();
    await expect(
      stale.service.assign(user, 'task-1', dto, { ifMatch: '2' }),
    ).rejects.toThrow('version 3');
    const raced = setup();
    raced.tx.task.updateMany.mockResolvedValue({ count: 0 });
    await expect(raced.service.assign(user, 'task-1', dto, opts)).rejects.toThrow(
      'changed since you read it',
    );
    expect(raced.tx.taskAssignment.create).not.toHaveBeenCalled();
    expect(stale.eventBus.emit).not.toHaveBeenCalled();
    expect(raced.eventBus.emit).not.toHaveBeenCalled();
  });

  it('logs a failed audit write instead of failing the change', async () => {
    const { service, audit } = setup();
    audit.write.mockRejectedValue(new Error('down'));
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await expect(service.assign(user, 'task-1', dto, opts)).resolves.toMatchObject({
      id: 'a-1',
    });
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

describe('TaskAssignmentsService.list', () => {
  it('needs task.read and pages newest first', async () => {
    const { service, prisma, access } = setup();
    prisma.taskAssignment.findMany.mockResolvedValue([
      assignment,
      { ...assignment, id: 'a-0' },
    ]);

    const res = await service.list(user, 'task-1', { limit: 1 });

    expect(access.assertCan).toHaveBeenCalledWith(user, 'project-1', 'task.read');
    expect(prisma.taskAssignment.findMany.mock.calls[0][0]).toMatchObject({
      where: { taskId: 'task-1' },
      orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }],
      take: 2,
    });
    expect(res.data).toHaveLength(1);
    expect(res.next_cursor).not.toBeNull();
  });
});

describe('recordAssignment', () => {
  it('stores a missing reason as null', async () => {
    const tx = { taskAssignment: { create: jest.fn() } };
    await recordAssignment(tx as never, {
      taskId: 't',
      previousAssigneeId: null,
      assigneeId: 'u',
      assignedBy: 'a',
      via: 'create',
    });
    expect(tx.taskAssignment.create.mock.calls[0][0].data.reason).toBeNull();
  });
});
