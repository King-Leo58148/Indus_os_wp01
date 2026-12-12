import { AnnouncementsController } from './announcements.controller';

describe('AnnouncementsController', () => {
  const mockService = { create: jest.fn(), findAll: jest.fn(), acknowledge: jest.fn() };
  let controller: AnnouncementsController;

  const reqWithUser = (userId: string) => ({ user: { userId } } as never);

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new AnnouncementsController(mockService as never);
  });

  it('create calls service.create with the authenticated user id and dto', async () => {
    mockService.create.mockResolvedValue({});
    const dto = { title: 'Hi', body: 'Body' };

    await controller.create(reqWithUser('user-1'), dto as never);

    expect(mockService.create).toHaveBeenCalledWith('user-1', dto);
  });

  it('findAll calls service.findAll with the query', async () => {
    mockService.findAll.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
    const query = { page: 1, pageSize: 20 };

    await controller.findAll(query as never);

    expect(mockService.findAll).toHaveBeenCalledWith(query);
  });

  it('acknowledge calls service.acknowledge with the authenticated user id and param id', async () => {
    mockService.acknowledge.mockResolvedValue({ acknowledged: true });

    await controller.acknowledge(reqWithUser('user-1'), 'ann-1');

    expect(mockService.acknowledge).toHaveBeenCalledWith('user-1', 'ann-1');
  });
});
