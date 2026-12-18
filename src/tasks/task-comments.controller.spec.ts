import { TaskCommentsController } from './task-comments.controller';

describe('TaskCommentsController', () => {
  const user = { userId: 'user-1', roles: ['EMPLOYEE'] };
  const req = { user, ip: '127.0.0.1' } as never;
  const comments = {
    create: jest.fn(),
    listForTask: jest.fn(),
    update: jest.fn(),
    remove: jest.fn(),
  };
  const controller = new TaskCommentsController(comments as never);

  beforeEach(() => jest.clearAllMocks());

  it('create passes the user, task, body, key and address on', async () => {
    const dto = { body: 'Looks good' } as never;

    await controller.create(req, 'task-1', dto, 'key-1');

    expect(comments.create).toHaveBeenCalledWith(user, 'task-1', dto, {
      idempotencyKey: 'key-1',
      sourceIp: '127.0.0.1',
    });
  });

  it('listForTask passes the user, task and query on', async () => {
    await controller.listForTask(req, 'task-1', { limit: 10 });

    expect(comments.listForTask).toHaveBeenCalledWith(user, 'task-1', { limit: 10 });
  });

  it('update passes the user, task, comment, body and address on', async () => {
    const dto = { body: 'Edited' } as never;

    await controller.update(req, 'task-1', 'comment-1', dto);

    expect(comments.update).toHaveBeenCalledWith(
      user,
      'task-1',
      'comment-1',
      dto,
      '127.0.0.1',
    );
  });

  it('remove passes the user, task, comment and address on', async () => {
    await controller.remove(req, 'task-1', 'comment-1');

    expect(comments.remove).toHaveBeenCalledWith(
      user,
      'task-1',
      'comment-1',
      '127.0.0.1',
    );
  });
});
