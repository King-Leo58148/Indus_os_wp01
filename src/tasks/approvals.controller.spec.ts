import { ApprovalsController } from './approvals.controller';

describe('ApprovalsController', () => {
  const user = { userId: 'user-1', roles: ['EMPLOYEE'] };
  const req = { user, ip: '127.0.0.1' } as never;
  const approvals = {
    create: jest.fn(),
    listForTask: jest.fn(),
    list: jest.fn(),
    findOne: jest.fn(),
    cancel: jest.fn(),
  };
  const decisions = { decide: jest.fn() };
  const controller = new ApprovalsController(approvals as never, decisions as never);

  beforeEach(() => jest.clearAllMocks());

  it('create passes the user, task, body, key and address on', async () => {
    const dto = { approverId: 'm', dueAt: '2027-01-01T00:00:00Z' };

    await controller.create(req, 'task-1', dto, 'key-1');

    expect(approvals.create).toHaveBeenCalledWith(user, 'task-1', dto, {
      idempotencyKey: 'key-1',
      sourceIp: '127.0.0.1',
    });
  });

  it('the read and cancel routes pass the user and arguments on', async () => {
    await controller.listForTask(req, 'task-1', { limit: 5 });
    await controller.list(req, { status: 'PENDING' } as never);
    await controller.findOne(req, 'a1');
    await controller.cancel(req, 'a1');

    expect(approvals.listForTask).toHaveBeenCalledWith(user, 'task-1', { limit: 5 });
    expect(approvals.list).toHaveBeenCalledWith(user, { status: 'PENDING' });
    expect(approvals.findOne).toHaveBeenCalledWith(user, 'a1');
    expect(approvals.cancel).toHaveBeenCalledWith(user, 'a1', { sourceIp: '127.0.0.1' });
  });

  it('decide passes the user, approval, body and address on', async () => {
    const dto = { decision: 'APPROVED' } as never;

    await controller.decide(req, 'a1', dto);

    expect(decisions.decide).toHaveBeenCalledWith(user, 'a1', dto, {
      sourceIp: '127.0.0.1',
    });
  });
});
