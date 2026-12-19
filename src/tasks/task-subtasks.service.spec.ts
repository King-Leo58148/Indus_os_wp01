import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { TasksService } from './tasks.service';

const now = new Date('2026-12-19T08:00:00Z');
const parent = {
  projectId: 'project-1',
  listId: 'list-1',
  taskTypeId: 'type-parent',
  parentTaskId: null,
};
const child = {
  id: 'sub-1',
  projectId: 'project-1',
  listId: 'list-1',
  parentTaskId: 'parent-1',
  title: 'Sub',
  priority: 'NONE',
  startDate: null,
  dueDate: null,
  createdAt: now,
  updatedAt: now,
  assigneeId: null,
  status: { id: 'status-1', name: 'Not Started', category: 'NOT_STARTED' },
};

function setup() {
  const tx = {
    $queryRaw: jest
      .fn()
      .mockResolvedValue([{ parent_task_id: null, category: 'not_started' }]),
    task: { create: jest.fn().mockResolvedValue(child) },
    activityEvent: { create: jest.fn() },
    idempotencyKey: { create: jest.fn() },
    taskAssignment: { create: jest.fn().mockResolvedValue({ id: 'a-1' }) },
  };
  const prisma = {
    task: { findFirst: jest.fn().mockResolvedValue(parent), findMany: jest.fn() },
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

beforeEach(() => jest.spyOn(Logger.prototype, 'error').mockImplementation());
afterEach(() => jest.restoreAllMocks());

describe('TasksService.createSubtask', () => {
  it('creates the subtask in the parent’s project and list, with the parent’s type', async () => {
    const { service, tx, access, audit } = setup();

    const created = await service.createSubtask(user, 'parent-1', { title: 'Sub' });

    expect(access.assertCan).toHaveBeenCalledWith(
      user,
      'project-1',
      'task.subtask.create',
    );
    expect(tx.task.create.mock.calls[0][0].data).toMatchObject({
      parentTaskId: 'parent-1',
      projectId: 'project-1',
      listId: 'list-1',
      taskTypeId: 'type-parent',
      createdBy: 'user-1',
    });
    expect(created.parentTaskId).toBe('parent-1');
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'TASK_CREATED', affectedRecordId: 'sub-1' }),
    );
  });

  it('locks the parent row inside the write, then writes the child and both histories', async () => {
    const { service, tx } = setup();

    await service.createSubtask(user, 'parent-1', { title: 'Sub' });

    const order = [
      tx.$queryRaw.mock.invocationCallOrder[0],
      tx.task.create.mock.invocationCallOrder[0],
    ];
    expect(order[0]).toBeLessThan(order[1]);
    const events = tx.activityEvent.create.mock.calls.map((c) => c[0].data);
    expect(events).toEqual([
      expect.objectContaining({ eventType: 'task.created', entityId: 'sub-1' }),
      expect.objectContaining({
        eventType: 'task.subtask_created',
        entityId: 'parent-1',
        metadata: { subtaskId: 'sub-1', title: 'Sub' },
      }),
    ]);
  });

  it('uses a task type given in the request', async () => {
    const { service, tx } = setup();
    await service.createSubtask(user, 'parent-1', { title: 'Sub', taskTypeId: 'type-2' });
    expect(tx.task.create.mock.calls[0][0].data.taskTypeId).toBe('type-2');
  });

  it('is refused, and writes nothing, without task.subtask.create', async () => {
    const { service, access, prisma } = setup();
    access.assertCan.mockRejectedValue(new ForbiddenException());
    await expect(
      service.createSubtask(user, 'parent-1', { title: 'Sub' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('asks for task.assign too when an assignee is given', async () => {
    const { service, access } = setup();
    await service.createSubtask(user, 'parent-1', { title: 'Sub', assigneeId: 'u-2' });
    expect(access.assertCan).toHaveBeenCalledWith(user, 'project-1', 'task.assign');
  });

  it('answers 404 for a missing or deleted parent, before any permission check', async () => {
    const { service, prisma, access } = setup();
    prisma.task.findFirst.mockResolvedValue(null);
    await expect(
      service.createSubtask(user, 'parent-1', { title: 'Sub' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(access.assertCan).not.toHaveBeenCalled();
  });

  it('refuses a subtask of a subtask (one level only)', async () => {
    const { service, prisma } = setup();
    prisma.task.findFirst.mockResolvedValue({ ...parent, parentTaskId: 'grand' });
    await expect(
      service.createSubtask(user, 'parent-1', { title: 'Sub' }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('re-checks the parent under the lock: deleted meanwhile gives 404, nothing is written', async () => {
    const { service, tx } = setup();
    tx.$queryRaw.mockResolvedValue([]);
    await expect(
      service.createSubtask(user, 'parent-1', { title: 'Sub' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.task.create).not.toHaveBeenCalled();
  });

  it.each(['done', 'closed'])(
    'refuses a subtask under a %s parent with 409 parent_closed, and writes nothing',
    async (category) => {
      const { service, tx } = setup();
      tx.$queryRaw.mockResolvedValue([{ parent_task_id: null, category }]);
      await expect(
        service.createSubtask(user, 'parent-1', { title: 'Sub' }),
      ).rejects.toMatchObject({
        status: 409,
        response: { error: 'parent_closed' },
      });
      expect(tx.task.create).not.toHaveBeenCalled();
      expect(tx.activityEvent.create).not.toHaveBeenCalled();
    },
  );

  it.each(['not_started', 'active'])('allows a %s parent', async (category) => {
    const { service, tx } = setup();
    tx.$queryRaw.mockResolvedValue([{ parent_task_id: null, category }]);
    await service.createSubtask(user, 'parent-1', { title: 'Sub' });
    expect(tx.task.create).toHaveBeenCalled();
  });

  it('refuses a missing type when the parent has none', async () => {
    const { service, prisma } = setup();
    prisma.task.findFirst.mockResolvedValue({ ...parent, taskTypeId: null });
    await expect(
      service.createSubtask(user, 'parent-1', { title: 'Sub' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a reviewer who is the assignee', async () => {
    const { service } = setup();
    await expect(
      service.createSubtask(user, 'parent-1', {
        title: 'Sub',
        assigneeId: 'u-2',
        reviewerId: 'u-2',
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('emits task.assigned for an assigned subtask', async () => {
    const { service, tx, eventBus } = setup();
    tx.task.create.mockResolvedValue({ ...child, assigneeId: 'u-2' });
    await service.createSubtask(user, 'parent-1', { title: 'Sub', assigneeId: 'u-2' });
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.objectContaining({ eventName: 'task.assigned', recordId: 'sub-1' }),
    );
  });

  it('keeps Idempotency-Keys per parent: the key is stored under the parent’s endpoint', async () => {
    const { service, tx, prisma } = setup();
    await service.createSubtask(
      user,
      'parent-1',
      { title: 'Sub' },
      { idempotencyKey: 'k' },
    );
    expect(prisma.idempotencyKey.findUnique).toHaveBeenCalledWith({
      where: {
        userId_endpoint_key: {
          userId: 'user-1',
          endpoint: 'POST /tasks/parent-1/subtasks',
          key: 'k',
        },
      },
    });
    expect(tx.idempotencyKey.create.mock.calls[0][0].data.endpoint).toBe(
      'POST /tasks/parent-1/subtasks',
    );
  });

  it('replays a stored reply for the same key and details, and refuses different details', async () => {
    const { service, prisma, tx } = setup();
    await service.createSubtask(
      user,
      'parent-1',
      { title: 'Sub' },
      { idempotencyKey: 'k' },
    );
    const stored = tx.idempotencyKey.create.mock.calls[0][0].data;
    prisma.idempotencyKey.findUnique.mockResolvedValue(stored);
    tx.task.create.mockClear();

    const again = await service.createSubtask(
      user,
      'parent-1',
      { title: 'Sub' },
      { idempotencyKey: 'k' },
    );
    expect(again).toEqual(stored.responseBody);
    expect(tx.task.create).not.toHaveBeenCalled();

    await expect(
      service.createSubtask(
        user,
        'parent-1',
        { title: 'Other' },
        { idempotencyKey: 'k' },
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('TasksService.listSubtasks', () => {
  const rows = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      ...child,
      id: `00000000-0000-4000-8000-00000000000${i}`,
    }));

  it('lists the live subtasks of the parent after checking task.read', async () => {
    const { service, prisma, access } = setup();
    prisma.task.findMany.mockResolvedValue(rows(2));
    const page = await service.listSubtasks(user, 'parent-1', {});
    expect(access.assertCan).toHaveBeenCalledWith(user, 'project-1', 'task.read');
    expect(prisma.task.findMany.mock.calls[0][0].where).toMatchObject({
      parentTaskId: 'parent-1',
      deletedAt: null,
    });
    expect(page.data).toHaveLength(2);
    expect(page.next_cursor).toBeNull();
  });

  it('is refused without task.read and reads nothing', async () => {
    const { service, prisma, access } = setup();
    access.assertCan.mockRejectedValue(new ForbiddenException());
    await expect(service.listSubtasks(user, 'parent-1', {})).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(prisma.task.findMany).not.toHaveBeenCalled();
  });

  it('answers 404 for a missing parent', async () => {
    const { service, prisma } = setup();
    prisma.task.findFirst.mockResolvedValue(null);
    await expect(service.listSubtasks(user, 'parent-1', {})).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('gives a next cursor when more follow, and refuses a cursor from another parent', async () => {
    const { service, prisma } = setup();
    prisma.task.findMany.mockResolvedValue(rows(3));
    const page = await service.listSubtasks(user, 'parent-1', { limit: 2 });
    expect(page.data).toHaveLength(2);
    expect(page.next_cursor).not.toBeNull();

    prisma.task.findFirst
      .mockResolvedValueOnce(parent) // the parent
      .mockResolvedValueOnce(null); // the cursor task is not this parent's
    await expect(
      service.listSubtasks(user, 'parent-1', { cursor: page.next_cursor! }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
