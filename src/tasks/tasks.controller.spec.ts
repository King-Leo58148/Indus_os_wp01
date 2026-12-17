import { TasksController } from './tasks.controller';

describe('TasksController', () => {
  const service = { create: jest.fn(), findOne: jest.fn(), list: jest.fn() };
  const updates = { update: jest.fn() };
  const reviewer = { change: jest.fn() };
  const transitions = { transition: jest.fn(), cancel: jest.fn(), reopen: jest.fn() };
  const controller = new TasksController(
    service as never,
    transitions as never,
    updates as never,
    reviewer as never,
  );
  const user = { userId: 'user-1' };
  const req = { user, ip: '127.0.0.1' } as never;

  beforeEach(() => jest.clearAllMocks());

  it('create passes the user, body, key and address on', async () => {
    const dto = { title: 'Task' } as never;

    await controller.create(req, dto, 'key-1');

    expect(service.create).toHaveBeenCalledWith(user, dto, {
      idempotencyKey: 'key-1',
      sourceIp: '127.0.0.1',
    });
  });

  it('findOne asks for recent activity only when included', async () => {
    await controller.findOne(req, 'task-1', {});
    await controller.findOne(req, 'task-1', { include: 'recentActivity' });

    expect(service.findOne.mock.calls).toEqual([
      [user, 'task-1', false],
      [user, 'task-1', true],
    ]);
  });

  it('list passes the user and the query on', async () => {
    const query = { projectId: 'project-1', limit: 2 } as never;

    await controller.list(req, query);

    expect(service.list).toHaveBeenCalledWith(user, query);
  });

  it('transition passes the user, id, body, headers and address on', async () => {
    const dto = { statusId: 'status-2' } as never;

    await controller.transition(req, 'task-1', dto, '3', 'key-1');

    expect(transitions.transition).toHaveBeenCalledWith(user, 'task-1', dto, {
      ifMatch: '3',
      idempotencyKey: 'key-1',
      sourceIp: '127.0.0.1',
    });
  });

  it.each(['cancel', 'reopen'] as const)(
    '%s passes the user, id, reason, headers and address on',
    async (action) => {
      const dto = { reason: 'Because' } as never;

      await controller[action](req, 'task-1', dto, '3', 'key-1');

      expect(transitions[action]).toHaveBeenCalledWith(user, 'task-1', dto, {
        ifMatch: '3',
        idempotencyKey: 'key-1',
        sourceIp: '127.0.0.1',
      });
    },
  );

  it('update passes the user, id, body, If-Match and address on', async () => {
    const dto = { title: 'New' } as never;

    await controller.update(req, 'task-1', dto, '3');

    expect(updates.update).toHaveBeenCalledWith(user, 'task-1', dto, {
      ifMatch: '3',
      sourceIp: '127.0.0.1',
    });
  });

  it('changeReviewer passes the user, id, body, If-Match and address on', async () => {
    const dto = { reviewerId: 'user-2', reason: 'Handover' } as never;

    await controller.changeReviewer(req, 'task-1', dto, '3');

    expect(reviewer.change).toHaveBeenCalledWith(user, 'task-1', dto, {
      ifMatch: '3',
      sourceIp: '127.0.0.1',
    });
  });
});
