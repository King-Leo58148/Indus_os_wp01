import { DiscussionsController } from './discussions.controller';

describe('DiscussionsController', () => {
  const mockService = {
    create: jest.fn(),
    findAll: jest.fn(),
    addComment: jest.fn(),
    listComments: jest.fn(),
  };
  let controller: DiscussionsController;

  const reqWithUser = (userId: string) => ({ user: { userId } } as never);

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new DiscussionsController(mockService as never);
  });

  it('create calls service.create with the authenticated user id and dto', async () => {
    mockService.create.mockResolvedValue({});
    const dto = { title: 'Topic' };

    await controller.create(reqWithUser('user-1'), dto as never);

    expect(mockService.create).toHaveBeenCalledWith('user-1', dto);
  });

  it('findAll calls service.findAll with the query', async () => {
    mockService.findAll.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
    const query = { page: 1, pageSize: 20 };

    await controller.findAll(query as never);

    expect(mockService.findAll).toHaveBeenCalledWith(query);
  });

  it('addComment calls service.addComment with the authenticated user id, param id, and dto', async () => {
    mockService.addComment.mockResolvedValue({});
    const dto = { body: 'Nice point' };

    await controller.addComment(reqWithUser('user-1'), 'disc-1', dto as never);

    expect(mockService.addComment).toHaveBeenCalledWith('user-1', 'disc-1', dto);
  });

  it('listComments calls service.listComments with param id and query', async () => {
    mockService.listComments.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
    const query = { page: 1, pageSize: 20 };

    await controller.listComments('disc-1', query as never);

    expect(mockService.listComments).toHaveBeenCalledWith('disc-1', query);
  });
});
