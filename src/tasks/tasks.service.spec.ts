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
