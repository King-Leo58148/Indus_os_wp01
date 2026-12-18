import {
  BadRequestException,
  ForbiddenException,
  Logger,
  UnprocessableEntityException,
} from '@nestjs/common';
import { TasksService } from './tasks.service';

const now = new Date('2026-12-13T08:00:00Z');
const row = {
  id: 'task-1',
  projectId: 'project-1',
  priority: 'NONE',
  startDate: null,
  dueDate: null,
  createdAt: now,
  updatedAt: now,
  status: { id: 'status-1', name: 'Not Started', category: 'NOT_STARTED' },
};

function setup() {
  const tx = {
    task: { create: jest.fn().mockResolvedValue(row) },
    activityEvent: { create: jest.fn() },
    idempotencyKey: { create: jest.fn() },
    taskAssignment: { create: jest.fn().mockResolvedValue({ id: 'a-1' }) },
  };
  const prisma = {
    project: { findUniqueOrThrow: jest.fn().mockResolvedValue({ orgId: 'org-1' }) },
    taskList: { findFirst: jest.fn().mockResolvedValue({}) },
    taskType: { findFirst: jest.fn().mockResolvedValue({}) },
    workflow: { findFirst: jest.fn().mockResolvedValue({ id: 'workflow-1' }) },
    status: { findFirst: jest.fn().mockResolvedValue({ id: 'status-1' }) },
    idempotencyKey: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
  };
  const access = {
    assertCan: jest.fn(),
    assignmentBlock: jest.fn().mockResolvedValue(null),
  };
  const audit = { write: jest.fn() };
  const eventBus = { emit: jest.fn() };
  const service = new TasksService(prisma as never, access as never, audit, eventBus);
  return { service, prisma, tx, access, audit, eventBus };
}

const user = { userId: 'user-1', roles: ['EMPLOYEE'], sessionId: 's-1' } as never;
const dto = {
  projectId: 'project-1',
  listId: 'list-1',
  taskTypeId: 'type-1',
  title: 'Task',
};

describe('TasksService.create', () => {
  it('writes the task and its activity together, then the audit entry', async () => {
    const { service, tx, audit } = setup();

    await service.create(user, dto);

    expect(tx.task.create.mock.calls[0][0].data).toMatchObject({
      statusId: 'status-1',
      priority: 'NONE',
      createdBy: 'user-1',
    });
    expect(tx.activityEvent.create.mock.calls[0][0].data).toMatchObject({
      eventType: 'task.created',
      entityId: 'task-1',
      actorId: 'user-1',
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: 'TASK_CREATED',
        affectedRecordId: 'task-1',
        sessionId: 's-1',
      }),
    );
  });

  it('writes nothing when the user may not create', async () => {
    const { service, access, prisma, audit } = setup();
    access.assertCan.mockRejectedValue(new ForbiddenException());

    await expect(service.create(user, dto)).rejects.toThrow(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });

  it('asks for task.assign only when there is an assignee', async () => {
    const { service, access } = setup();

    await service.create(user, dto);
    expect(access.assertCan.mock.calls.map((c) => c[2])).toEqual(['task.create']);

    access.assertCan.mockClear();
    await service.create(user, { ...dto, assigneeId: 'user-2' });
    expect(access.assertCan.mock.calls.map((c) => c[2])).toEqual([
      'task.create',
      'task.assign',
    ]);
  });

  it('refuses a reviewer who is the assignee', async () => {
    const { service, prisma } = setup();

    await expect(
      service.create(user, { ...dto, assigneeId: 'u', reviewerId: 'u' }),
    ).rejects.toThrow(UnprocessableEntityException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(['NOT_MEMBER', 'VIEWER'])(
    'refuses an assignee or reviewer who is %s',
    async (block) => {
      const { service, access, prisma } = setup();
      access.assignmentBlock.mockResolvedValue(block);

      for (const field of ['assigneeId', 'reviewerId']) {
        await expect(service.create(user, { ...dto, [field]: 'u' })).rejects.toThrow(
          BadRequestException,
        );
      }
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it('refuses a start date after the due date and allows the same day', async () => {
    const { service } = setup();
    const dates = (startDate: string, dueDate: string) => ({
      ...dto,
      startDate,
      dueDate,
    });

    await expect(service.create(user, dates('2026-03-16', '2026-03-15'))).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      service.create(user, dates('2026-03-15', '2026-03-15')),
    ).resolves.toBeDefined();
  });

  it('emits task.assigned after the audit entry when the task has an assignee', async () => {
    const { service, tx, audit, eventBus } = setup();
    tx.task.create.mockResolvedValue({ ...row, assigneeId: 'user-2' });

    await service.create(user, { ...dto, assigneeId: 'user-2' });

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
          assigneeId: 'user-2',
          previousAssigneeId: null,
          assignmentId: 'a-1',
          via: 'create',
        },
      }),
    );
    expect(audit.write.mock.invocationCallOrder[0]).toBeLessThan(
      eventBus.emit.mock.invocationCallOrder[0],
    );
  });

  it('emits nothing for a task created without an assignee', async () => {
    const { service, eventBus } = setup();
    await service.create(user, dto);
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('emits nothing when the create is refused', async () => {
    const { service, access, eventBus } = setup();
    access.assertCan.mockRejectedValue(new ForbiddenException());
    await expect(service.create(user, { ...dto, assigneeId: 'user-2' })).rejects.toThrow(
      ForbiddenException,
    );
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('emits nothing again when a repeated Idempotency-Key replays the first task', async () => {
    const { service, tx, prisma, eventBus } = setup();
    tx.task.create.mockResolvedValue({ ...row, assigneeId: 'user-2' });
    const body = { ...dto, assigneeId: 'user-2' };

    await service.create(user, body, { idempotencyKey: 'k-1' });
    const saved = tx.idempotencyKey.create.mock.calls[0][0].data;
    prisma.idempotencyKey.findUnique.mockResolvedValue(saved);
    const again = await service.create(user, body, { idempotencyKey: 'k-1' });

    expect(again).toMatchObject({ id: 'task-1' });
    expect(eventBus.emit).toHaveBeenCalledTimes(1);
  });

  it('still returns the task, and logs, when the audit write fails', async () => {
    const { service, audit } = setup();
    audit.write.mockRejectedValue(new Error('audit down'));
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation();

    await expect(service.create(user, dto)).resolves.toMatchObject({ id: 'task-1' });
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

const CURSOR_ID = '11111111-1111-4111-8111-111111111111';
const cursorFor = (id: string) =>
  Buffer.from(JSON.stringify({ v: 1, id })).toString('base64url');

describe('TasksService.list', () => {
  function setupList(readable: 'all' | string[]) {
    const prisma = {
      task: {
        findMany: jest.fn().mockResolvedValue([row]),
        findFirst: jest.fn().mockResolvedValue({ id: CURSOR_ID }),
      },
    };
    const access = { readableProjectIds: jest.fn().mockResolvedValue(readable) };
    const service = new TasksService(
      prisma as never,
      access as never,
      { write: jest.fn() },
      { emit: jest.fn() },
    );
    return { service, prisma, access };
  }
  const whereOf = (prisma: ReturnType<typeof setupList>['prisma']) =>
    prisma.task.findMany.mock.calls[0][0].where;

  it('returns the page, newest first, with no next cursor on the last page', async () => {
    const { service, prisma } = setupList(['project-1']);

    const page = await service.list(user, { limit: 3 });

    expect(page.data).toHaveLength(1);
    expect(page.next_cursor).toBeNull();
    expect(prisma.task.findMany.mock.calls[0][0]).toMatchObject({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 4,
    });
    expect(prisma.task.findMany.mock.calls[0][0]).not.toHaveProperty('cursor');
  });

  it('defaults to 50 a page', async () => {
    const { service, prisma } = setupList(['project-1']);

    await service.list(user, {});

    expect(prisma.task.findMany.mock.calls[0][0]).toMatchObject({ take: 51 });
  });

  it('gives a cursor for the last task on the page when more follow', async () => {
    const { service, prisma } = setupList(['project-1']);
    const second = { ...row, id: 'task-2' };
    prisma.task.findMany.mockResolvedValue([row, second, { ...row, id: 'task-3' }]);

    const page = await service.list(user, { limit: 2 });

    expect(page.data.map((task) => task.id)).toEqual(['task-1', 'task-2']);
    expect(page.next_cursor).toBe(
      Buffer.from(JSON.stringify({ v: 1, id: 'task-2' })).toString('base64url'),
    );
  });

  it('starts after the cursor task, once it is checked against what the caller may read', async () => {
    const { service, prisma } = setupList(['project-1']);

    await service.list(user, { cursor: cursorFor(CURSOR_ID) });

    expect(prisma.task.findFirst.mock.calls[0][0].where).toEqual({
      id: CURSOR_ID,
      projectId: { in: ['project-1'] },
    });
    const query = prisma.task.findMany.mock.calls[0][0];
    expect(query).toMatchObject({ cursor: { id: CURSOR_ID } });
    // The cursor task is left out by its ID, not by skipping a row, so a cursor
    // task that has been deleted since cannot make a following task vanish.
    expect(query).not.toHaveProperty('skip');
    expect(query.where.NOT).toEqual({ id: CURSOR_ID });
  });

  it('refuses a cursor that does not decode, or is not for a task they may read', async () => {
    const { service, prisma } = setupList(['project-1']);

    for (const cursor of [
      'not-a-cursor',
      Buffer.from('{"v":2,"id":"x"}').toString('base64url'),
      cursorFor('not-a-uuid'),
    ]) {
      await expect(service.list(user, { cursor })).rejects.toThrow(BadRequestException);
    }
    prisma.task.findFirst.mockResolvedValue(null);
    await expect(service.list(user, { cursor: cursorFor(CURSOR_ID) })).rejects.toThrow(
      BadRequestException,
    );
    expect(prisma.task.findMany).not.toHaveBeenCalled();
  });

  it('limits a member to their projects and hides deleted tasks and projects', async () => {
    const { service, prisma } = setupList(['project-1', 'project-2']);

    await service.list(user, {});

    expect(whereOf(prisma)).toMatchObject({
      deletedAt: null,
      project: { deletedAt: null },
    });
    expect(whereOf(prisma).AND).toEqual([
      { projectId: { in: ['project-1', 'project-2'] } },
      {},
    ]);
  });

  it('puts no project limit on an admin', async () => {
    const { service, prisma } = setupList('all');

    await service.list(user, {});

    expect(whereOf(prisma)).toMatchObject({
      deletedAt: null,
      project: { deletedAt: null },
    });
    expect(whereOf(prisma).projectId).toBeUndefined();
  });

  it('returns nothing, and asks the database nothing, for a user with no projects', async () => {
    const { service, prisma } = setupList([]);

    await expect(service.list(user, {})).resolves.toEqual({
      data: [],
      next_cursor: null,
    });
    expect(prisma.task.findMany).not.toHaveBeenCalled();
  });

  it('returns nothing for a projectId the caller cannot read', async () => {
    const { service, prisma } = setupList(['project-1']);

    const page = await service.list(user, { projectId: 'project-9' });

    expect(page).toEqual({ data: [], next_cursor: null });
    expect(prisma.task.findMany).not.toHaveBeenCalled();
  });

  it('lets an admin filter on any project', async () => {
    const { service, prisma } = setupList('all');

    await service.list(user, { projectId: 'project-9' });

    expect(whereOf(prisma).AND).toEqual([{}, { projectId: 'project-9' }]);
  });

  it('narrows to the project asked for when the caller can read it', async () => {
    const { service, prisma } = setupList(['project-1', 'project-2']);

    await service.list(user, { projectId: 'project-2' });

    // The readable limit stays; the filter is added beside it, never in its place.
    expect(whereOf(prisma).AND).toEqual([
      { projectId: { in: ['project-1', 'project-2'] } },
      { projectId: 'project-2' },
    ]);
  });

  it('escapes % _ and \\ in a search, so they match themselves', async () => {
    const { service, prisma } = setupList('all');

    await service.list(user, { q: '100%_a\\b' });

    expect(whereOf(prisma).OR[0]).toEqual({
      title: { contains: '100\\%\\_a\\\\b', mode: 'insensitive' },
    });
  });

  it('turns the filters into conditions', async () => {
    const { service, prisma } = setupList('all');

    await service.list(user, {
      listId: 'l',
      assigneeId: 'a',
      reviewerId: 'r',
      statusId: 's',
      taskTypeId: 't',
      dueBefore: '2026-12-31',
      q: 'Report',
    });

    expect(whereOf(prisma)).toMatchObject({
      listId: 'l',
      assigneeId: 'a',
      reviewerId: 'r',
      statusId: 's',
      taskTypeId: 't',
      dueDate: { lte: new Date('2026-12-31') },
      OR: [
        { title: { contains: 'Report', mode: 'insensitive' } },
        { description: { contains: 'Report', mode: 'insensitive' } },
      ],
    });
  });
});

describe('TasksService.findOne: pendingApproval', () => {
  const pending = {
    id: 'approval-1',
    taskId: 'task-1',
    requestedBy: 'user-2',
    approverId: 'user-3',
    status: 'PENDING',
    dueAt: new Date('2027-01-01T00:00:00Z'),
    createdAt: now,
    updatedAt: now,
    decisions: [],
  };
  const read = (
    permissions: string[],
    isAdmin = false,
    found: object | null = pending,
  ) => {
    const prisma = {
      task: { findFirst: jest.fn().mockResolvedValue(row) },
      taskApprovalRequest: { findFirst: jest.fn().mockResolvedValue(found) },
    };
    const access = {
      assertCan: jest.fn(),
      resolve: jest.fn().mockResolvedValue({
        isAdmin,
        isMember: true,
        permissions: new Set(permissions),
      }),
    };
    const service = new TasksService(
      prisma as never,
      access as never,
      { write: jest.fn() },
      { emit: jest.fn() },
    );
    return { service, prisma };
  };

  it('includes the waiting request for a caller with approval.read', async () => {
    const { service, prisma } = read(['task.read', 'approval.read']);

    const res = await service.findOne(user, 'task-1');

    expect(res.pendingApproval).toMatchObject({ id: 'approval-1', status: 'PENDING' });
    expect(prisma.taskApprovalRequest.findFirst.mock.calls[0][0].where).toEqual({
      taskId: 'task-1',
      status: 'PENDING',
    });
  });

  it('is null when nothing waits, and present for an admin', async () => {
    const { service } = read([], true, null);
    const res = await service.findOne(user, 'task-1');
    expect(res).toHaveProperty('pendingApproval', null);
  });

  it('is left out, and not looked up, without approval.read', async () => {
    const { service, prisma } = read(['task.read']);
    const res = await service.findOne(user, 'task-1');
    expect(res).not.toHaveProperty('pendingApproval');
    expect(prisma.taskApprovalRequest.findFirst).not.toHaveBeenCalled();
  });
});
