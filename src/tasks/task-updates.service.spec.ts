import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { TaskUpdatesService } from './task-updates.service';

const now = new Date('2026-12-17T08:00:00Z');
const task = {
  id: 'task-1',
  orgId: 'org-1',
  projectId: 'project-1',
  listId: 'list-1',
  taskTypeId: 'type-1',
  title: 'Old title',
  description: 'Old description',
  priority: 'NORMAL',
  assigneeId: 'assignee-1',
  reviewerId: 'reviewer-1',
  startDate: null,
  dueDate: new Date('2026-12-31'),
  version: 3,
  deletedAt: null,
  status: { id: 's1', name: 'In Progress', category: 'ACTIVE' },
};
const stored = { ...task, createdAt: now, updatedAt: now };

function setup() {
  const tx = {
    task: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ ...stored, title: 'New title', version: 4 }),
      count: jest.fn().mockResolvedValue(0),
    },
    activityEvent: { create: jest.fn() },
    taskAssignment: { create: jest.fn().mockResolvedValue({ id: 'a-1' }) },
  };
  const prisma = {
    task: { findFirst: jest.fn().mockResolvedValue(stored) },
    taskList: { findFirst: jest.fn().mockResolvedValue({ id: 'list-2' }) },
    taskType: { findFirst: jest.fn().mockResolvedValue({ id: 'type-2' }) },
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
  };
  const access = {
    assertCan: jest.fn(),
    assignmentBlock: jest.fn().mockResolvedValue(null),
  };
  const audit = { write: jest.fn() };
  const eventBus = { emit: jest.fn() };
  const service = new TaskUpdatesService(
    prisma as never,
    access as never,
    audit,
    eventBus,
  );
  return { service, prisma, tx, access, audit, eventBus };
}

const user = { userId: 'user-1', roles: ['EMPLOYEE'], sessionId: 's-1' } as never;
const opts = { ifMatch: '3' };
const statusOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 0,
    (err: HttpException) => err.getStatus(),
  );

describe('TaskUpdatesService.update', () => {
  it('changes the field, bumps the version, and writes activity then audit', async () => {
    const { service, tx, audit } = setup();

    const result = await service.update(
      user,
      'task-1',
      { title: 'New title' },
      {
        ...opts,
        sourceIp: '10.0.0.1',
      },
    );

    expect(result).toMatchObject({ id: 'task-1', title: 'New title', version: 4 });
    expect(tx.task.updateMany).toHaveBeenCalledWith({
      where: { id: 'task-1', version: 3, deletedAt: null },
      data: { title: 'New title', version: { increment: 1 } },
    });
    expect(tx.activityEvent.create.mock.calls[0][0].data).toMatchObject({
      orgId: 'org-1',
      entityId: 'task-1',
      actorId: 'user-1',
      eventType: 'task.updated',
      beforeJson: { title: 'Old title', version: 3 },
      afterJson: { title: 'New title', version: 4 },
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: 'TASK_UPDATED',
        previousValue: { title: 'Old title' },
        newValue: { title: 'New title' },
        sourceIp: '10.0.0.1',
      }),
    );
  });

  it('records only the fields that really changed', async () => {
    const { service, tx } = setup();

    await service.update(
      user,
      'task-1',
      { title: 'New title', description: 'Old description' },
      opts,
    );

    expect(tx.activityEvent.create.mock.calls[0][0].data).toMatchObject({
      beforeJson: { title: 'Old title' },
      afterJson: { title: 'New title' },
    });
    expect(tx.activityEvent.create.mock.calls[0][0].data.beforeJson).not.toHaveProperty(
      'description',
    );
  });

  it('writes nothing, and keeps the version, when nothing differs', async () => {
    const { service, prisma, audit } = setup();

    const result = await service.update(
      user,
      'task-1',
      { title: 'Old title', priority: 'NORMAL' as never, dueDate: '2026-12-31' },
      opts,
    );

    expect(result).toMatchObject({ version: 3, title: 'Old title' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });

  it('checks task.update first, before it reads the body or the headers', async () => {
    const { service, access, prisma } = setup();
    access.assertCan.mockRejectedValue(new ForbiddenException());

    await expect(
      service.update(user, 'task-1', { reviewerId: 'x' } as never, {}),
    ).rejects.toThrow(ForbiddenException);
    expect(access.assertCan).toHaveBeenCalledWith(user, 'project-1', 'task.update');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers 404 for a missing task, before any permission check', async () => {
    const { service, prisma, access } = setup();
    prisma.task.findFirst.mockResolvedValue(null);

    await expect(service.update(user, 'task-1', { title: 'x' }, opts)).rejects.toThrow(
      NotFoundException,
    );
    expect(access.assertCan).not.toHaveBeenCalled();
  });

  describe('the reviewer and the status', () => {
    it.each([
      ['reviewerId', 'someone'],
      ['reviewer_id', 'someone'],
      ['statusId', 'a-status'],
      ['status_id', 'a-status'],
      ['reviewerId', null],
      ['statusId', null],
    ])('refuses %s (%p) with 422, and writes nothing', async (field, value) => {
      const { service, prisma } = setup();

      await expect(
        service.update(user, 'task-1', { title: 'ok', [field]: value } as never, opts),
      ).rejects.toThrow(UnprocessableEntityException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('refuses them even when they are the only thing sent, and even with no If-Match', async () => {
      const { service } = setup();

      expect(
        await statusOf(service.update(user, 'task-1', { reviewerId: 'x' } as never, {})),
      ).toBe(422);
    });
  });

  describe('permissions beyond task.update', () => {
    it('needs task.assign to change the assignee, even to null', async () => {
      for (const assigneeId of ['new-assignee', null]) {
        const { service, access } = setup();

        await service.update(user, 'task-1', { assigneeId }, opts);

        expect(access.assertCan).toHaveBeenCalledWith(user, 'project-1', 'task.assign');
      }
    });

    it('refuses an assignee change from someone without task.assign', async () => {
      const { service, access, prisma } = setup();
      access.assertCan.mockImplementation((_user, _project, permission) =>
        permission === 'task.assign'
          ? Promise.reject(new ForbiddenException())
          : undefined,
      );

      await expect(
        service.update(user, 'task-1', { assigneeId: 'x' }, opts),
      ).rejects.toThrow(ForbiddenException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('needs task.move.list to change the list, and not otherwise', async () => {
      const moving = setup();
      await moving.service.update(user, 'task-1', { listId: 'list-2' }, opts);
      expect(moving.access.assertCan).toHaveBeenCalledWith(
        user,
        'project-1',
        'task.move.list',
      );

      const plain = setup();
      await plain.service.update(user, 'task-1', { title: 'New title' }, opts);
      expect(plain.access.assertCan).toHaveBeenCalledTimes(1);
    });
  });

  describe('versions', () => {
    it('answers 428 without If-Match and 400 for a malformed one', async () => {
      const { service } = setup();

      expect(await statusOf(service.update(user, 'task-1', { title: 'x' }, {}))).toBe(
        428,
      );
      expect(
        await statusOf(
          service.update(user, 'task-1', { title: 'x' }, { ifMatch: 'abc' }),
        ),
      ).toBe(400);
    });

    it('answers 409 for a stale If-Match, and writes nothing', async () => {
      const { service, prisma } = setup();

      expect(
        await statusOf(service.update(user, 'task-1', { title: 'x' }, { ifMatch: '2' })),
      ).toBe(409);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('answers 409 when the task changed between the read and the write', async () => {
      const { service, tx } = setup();
      tx.task.updateMany.mockResolvedValue({ count: 0 });

      expect(await statusOf(service.update(user, 'task-1', { title: 'x' }, opts))).toBe(
        409,
      );
      expect(tx.activityEvent.create).not.toHaveBeenCalled();
    });

    it('answers 400 when no field is sent', async () => {
      const { service } = setup();

      await expect(service.update(user, 'task-1', {}, opts)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('what the change points at', () => {
    it('refuses a list from another project', async () => {
      const { service, prisma } = setup();
      prisma.taskList.findFirst.mockResolvedValue(null);

      await expect(
        service.update(user, 'task-1', { listId: 'elsewhere' }, opts),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.taskList.findFirst.mock.calls[0][0].where).toMatchObject({
        id: 'elsewhere',
        projectId: 'project-1',
        deletedAt: null,
      });
    });

    it('refuses an unknown task type, looked up in the task’s organization', async () => {
      const { service, prisma } = setup();
      prisma.taskType.findFirst.mockResolvedValue(null);

      await expect(
        service.update(user, 'task-1', { taskTypeId: 'nope' }, opts),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.taskType.findFirst.mock.calls[0][0].where).toMatchObject({
        orgId: 'org-1',
      });
    });

    it.each([
      ['NOT_MEMBER', /member/],
      ['VIEWER', /viewer/],
    ])('refuses an assignee who is %s', async (block, message) => {
      const { service, access } = setup();
      access.assignmentBlock.mockResolvedValue(block);

      await expect(
        service.update(user, 'task-1', { assigneeId: 'new' }, opts),
      ).rejects.toThrow(message);
    });

    it('does not re-check an assignee who is not changing', async () => {
      const { service, access } = setup();

      await service.update(
        user,
        'task-1',
        { assigneeId: 'assignee-1', title: 'New title' },
        opts,
      );

      expect(access.assignmentBlock).not.toHaveBeenCalled();
    });

    it('lets the assignee be removed', async () => {
      const { service, tx } = setup();

      await service.update(user, 'task-1', { assigneeId: null }, opts);

      expect(tx.task.updateMany.mock.calls[0][0].data).toMatchObject({
        assigneeId: null,
      });
    });

    it('keeps an assignee change in the assignment history, in the same transaction', async () => {
      const { service, tx } = setup();
      tx.task.findUniqueOrThrow.mockResolvedValue({
        ...stored,
        assigneeId: null,
        version: 4,
      });

      await service.update(user, 'task-1', { assigneeId: null }, opts);

      expect(tx.taskAssignment.create).toHaveBeenCalledWith({
        data: {
          taskId: 'task-1',
          previousAssigneeId: task.assigneeId,
          assigneeId: null,
          assignedBy: 'user-1',
          reason: null,
          via: 'update',
        },
      });
    });

    it('adds no assignment history when the assignee does not change', async () => {
      const { service, tx, eventBus } = setup();

      await service.update(user, 'task-1', { title: 'New title' }, opts);

      expect(tx.taskAssignment.create).not.toHaveBeenCalled();
      expect(eventBus.emit).not.toHaveBeenCalled();
    });

    it('emits task.assigned after a change of assignee, keyed by the history row', async () => {
      const { service, tx, audit, eventBus } = setup();
      tx.task.findUniqueOrThrow.mockResolvedValue({
        ...stored,
        assigneeId: 'assignee-2',
        version: 4,
      });

      await service.update(user, 'task-1', { assigneeId: 'assignee-2' }, opts);

      expect(eventBus.emit).toHaveBeenCalledTimes(1);
      expect(eventBus.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          eventName: 'task.assigned',
          recordId: 'task-1',
          actorId: 'user-1',
          idempotencyKey: 'task.assigned:a-1',
          orgId: 'org-1',
          payload: {
            taskId: 'task-1',
            assigneeId: 'assignee-2',
            previousAssigneeId: 'assignee-1',
            assignmentId: 'a-1',
            via: 'update',
          },
        }),
      );
      expect(audit.write.mock.invocationCallOrder[0]).toBeLessThan(
        eventBus.emit.mock.invocationCallOrder[0],
      );
    });

    it('emits nothing when the assignee is removed', async () => {
      const { service, tx, eventBus } = setup();
      tx.task.findUniqueOrThrow.mockResolvedValue({
        ...stored,
        assigneeId: null,
        version: 4,
      });

      await service.update(user, 'task-1', { assigneeId: null }, opts);

      expect(tx.taskAssignment.create).toHaveBeenCalled();
      expect(eventBus.emit).not.toHaveBeenCalled();
    });

    it('emits nothing when the write loses to another change (409)', async () => {
      const { service, tx, eventBus } = setup();
      tx.task.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.update(user, 'task-1', { assigneeId: 'assignee-2' }, opts),
      ).rejects.toThrow(HttpException);
      expect(eventBus.emit).not.toHaveBeenCalled();
    });

    it('answers 422 when the new assignee is the reviewer', async () => {
      const { service, prisma } = setup();

      await expect(
        service.update(user, 'task-1', { assigneeId: 'reviewer-1' }, opts),
      ).rejects.toThrow(UnprocessableEntityException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('turns a null priority into none, and clears a null date', async () => {
      const { service, tx } = setup();

      await service.update(user, 'task-1', { priority: null, dueDate: null }, opts);

      expect(tx.task.updateMany.mock.calls[0][0].data).toMatchObject({
        priority: 'NONE',
        dueDate: null,
      });
    });
  });

  describe('dates', () => {
    it('refuses a start date after the due date that is already stored', async () => {
      const { service } = setup();

      await expect(
        service.update(user, 'task-1', { startDate: '2027-01-01' }, opts),
      ).rejects.toThrow(BadRequestException);
    });

    it('refuses a due date before the start date that is already stored', async () => {
      const { service, prisma } = setup();
      prisma.task.findFirst.mockResolvedValue({
        ...stored,
        startDate: new Date('2026-12-10'),
      });

      await expect(
        service.update(user, 'task-1', { dueDate: '2026-12-01' }, opts),
      ).rejects.toThrow(BadRequestException);
    });

    it('accepts both dates together, and a start equal to the due date', async () => {
      const { service } = setup();

      await service.update(user, 'task-1', { startDate: '2026-12-31' }, opts);
      await service.update(
        user,
        'task-1',
        { startDate: '2026-01-01', dueDate: '2026-02-01' },
        opts,
      );
    });

    it('accepts clearing the due date while a start date stays', async () => {
      const { service, prisma } = setup();
      prisma.task.findFirst.mockResolvedValue({
        ...stored,
        startDate: new Date('2026-12-10'),
      });

      await expect(
        service.update(user, 'task-1', { dueDate: null }, opts),
      ).resolves.toBeDefined();
    });
  });

  it('still reports success when only the audit write fails', async () => {
    const { service, audit } = setup();
    audit.write.mockRejectedValue(new Error('audit down'));
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation();

    await expect(
      service.update(user, 'task-1', { title: 'New title' }, opts),
    ).resolves.toMatchObject({
      version: 4,
    });
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });
});

describe('TaskUpdatesService.remove', () => {
  it('soft deletes with a version check, then writes activity and audit', async () => {
    const { service, tx, access, audit } = setup();

    await service.remove(user, 'task-1', { ...opts, sourceIp: 'ip' });

    expect(access.assertCan).toHaveBeenCalledWith(user, 'project-1', 'task.delete');
    expect(tx.task.updateMany).toHaveBeenCalledWith({
      where: { id: 'task-1', version: 3, deletedAt: null },
      data: { deletedAt: expect.any(Date), version: { increment: 1 } },
    });
    expect(tx.task.count).toHaveBeenCalledWith({
      where: {
        parentTaskId: 'task-1',
        deletedAt: null,
        status: { category: { notIn: ['DONE', 'CLOSED'] } },
      },
    });
    expect(tx.activityEvent.create.mock.calls[0][0].data).toMatchObject({
      eventType: 'task.deleted',
      beforeJson: { deletedAt: null, version: 3 },
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'TASK_DELETED', sourceIp: 'ip' }),
    );
  });

  it('answers 409 open_subtasks and writes no history while a subtask is open', async () => {
    const { service, tx, audit } = setup();
    tx.task.count.mockResolvedValue(2);

    let error: HttpException | undefined;
    await service.remove(user, 'task-1', opts).catch((e) => (error = e));

    expect(error?.getStatus()).toBe(409);
    expect(JSON.stringify(error?.getResponse())).toContain('open_subtasks');
    expect(tx.activityEvent.create).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });

  it('answers 428 without If-Match and 409 for a stale one, before writing', async () => {
    const { service, prisma } = setup();

    expect(await statusOf(service.remove(user, 'task-1', {}))).toBe(428);
    expect(await statusOf(service.remove(user, 'task-1', { ifMatch: '2' }))).toBe(409);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers 409 when the task changed between the read and the write', async () => {
    const { service, tx } = setup();
    tx.task.updateMany.mockResolvedValue({ count: 0 });

    expect(await statusOf(service.remove(user, 'task-1', opts))).toBe(409);
    expect(tx.activityEvent.create).not.toHaveBeenCalled();
  });

  it('answers 404 for a missing or deleted task, and 403 without task.delete', async () => {
    const { service, prisma, access } = setup();
    access.assertCan.mockRejectedValue(new ForbiddenException());
    expect(await statusOf(service.remove(user, 'task-1', opts))).toBe(403);

    prisma.task.findFirst.mockResolvedValue(null);
    expect(await statusOf(service.remove(user, 'task-1', opts))).toBe(404);
  });

  it('still succeeds when the audit write fails', async () => {
    const { service, audit } = setup();
    audit.write.mockRejectedValue(new Error('down'));
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation();

    await expect(service.remove(user, 'task-1', opts)).resolves.toBeUndefined();
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });
});
