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
  const service = new TasksService(prisma as never, access as never, audit);
  return { service, prisma, tx, access, audit };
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

  it('still returns the task, and logs, when the audit write fails', async () => {
    const { service, audit } = setup();
    audit.write.mockRejectedValue(new Error('audit down'));
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation();

    await expect(service.create(user, dto)).resolves.toMatchObject({ id: 'task-1' });
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

describe('TasksService.list', () => {
  function setupList(readable: 'all' | string[]) {
    const prisma = {
      task: {
        findMany: jest.fn().mockResolvedValue([row]),
        count: jest.fn().mockResolvedValue(7),
      },
    };
    const access = { readableProjectIds: jest.fn().mockResolvedValue(readable) };
    const service = new TasksService(prisma as never, access as never, {
      write: jest.fn(),
    });
    return { service, prisma, access };
  }
  const whereOf = (prisma: ReturnType<typeof setupList>['prisma']) =>
    prisma.task.findMany.mock.calls[0][0].where;

  it('returns the page with its total, newest first', async () => {
    const { service, prisma } = setupList(['project-1']);

    const page = await service.list(user, { page: 2, pageSize: 3 });

    expect(page).toMatchObject({ total: 7, page: 2, pageSize: 3 });
    expect(page.items).toHaveLength(1);
    expect(prisma.task.findMany.mock.calls[0][0]).toMatchObject({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: 3,
      take: 3,
    });
    expect(prisma.task.count).toHaveBeenCalledWith({ where: whereOf(prisma) });
  });

  it('defaults to page 1 of 50', async () => {
    const { service, prisma } = setupList(['project-1']);

    await expect(service.list(user, {})).resolves.toMatchObject({
      page: 1,
      pageSize: 50,
    });
    expect(prisma.task.findMany.mock.calls[0][0]).toMatchObject({ skip: 0, take: 50 });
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

    await expect(service.list(user, { page: 2 })).resolves.toEqual({
      items: [],
      total: 0,
      page: 2,
      pageSize: 50,
    });
    expect(prisma.task.findMany).not.toHaveBeenCalled();
    expect(prisma.task.count).not.toHaveBeenCalled();
  });

  it('returns nothing for a projectId the caller cannot read', async () => {
    const { service, prisma } = setupList(['project-1']);

    const page = await service.list(user, { projectId: 'project-9' });

    expect(page).toMatchObject({ items: [], total: 0 });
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
