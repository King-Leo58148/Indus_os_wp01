import { ReviewsController } from './reviews.controller';

describe('ReviewsController', () => {
  const user = { userId: 'user-1', roles: ['EMPLOYEE'] };
  const req = { user, ip: '127.0.0.1' } as never;
  const reviews = {
    create: jest.fn(),
    listForTask: jest.fn(),
    list: jest.fn(),
    findOne: jest.fn(),
  };
  const actions = {
    complete: jest.fn(),
    cancel: jest.fn(),
    comment: jest.fn(),
    listComments: jest.fn(),
  };
  const controller = new ReviewsController(reviews as never, actions as never);

  beforeEach(() => jest.clearAllMocks());

  it('create passes the user, task, body, key and address on', async () => {
    const dto = { reviewType: 'TECHNICAL', reviewerId: 'user-2' } as never;

    await controller.create(req, 'task-1', dto, 'key-1');

    expect(reviews.create).toHaveBeenCalledWith(user, 'task-1', dto, {
      idempotencyKey: 'key-1',
      sourceIp: '127.0.0.1',
    });
  });

  it('listForTask, list and findOne pass the user and arguments on', async () => {
    await controller.listForTask(req, 'task-1', { limit: 5 });
    await controller.list(req, { status: 'PENDING' } as never);
    await controller.findOne(req, 'review-1');

    expect(reviews.listForTask).toHaveBeenCalledWith(user, 'task-1', { limit: 5 });
    expect(reviews.list).toHaveBeenCalledWith(user, { status: 'PENDING' });
    expect(reviews.findOne).toHaveBeenCalledWith(user, 'review-1');
  });

  it('complete, cancel, comment and listComments pass everything on', async () => {
    await controller.complete(req, 'r1', { status: 'PASSED', summary: 's' } as never);
    await controller.cancel(req, 'r1', { reason: 'why' });
    await controller.comment(req, 'r1', { body: 'hi' } as never, 'k1');
    await controller.listComments(req, 'r1', { limit: 3 });

    expect(actions.complete).toHaveBeenCalledWith(
      user,
      'r1',
      { status: 'PASSED', summary: 's' },
      { sourceIp: '127.0.0.1' },
    );
    expect(actions.cancel).toHaveBeenCalledWith(
      user,
      'r1',
      { reason: 'why' },
      { sourceIp: '127.0.0.1' },
    );
    expect(actions.comment).toHaveBeenCalledWith(
      user,
      'r1',
      { body: 'hi' },
      { idempotencyKey: 'k1' },
    );
    expect(actions.listComments).toHaveBeenCalledWith(user, 'r1', { limit: 3 });
  });
});
