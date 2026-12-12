import { MeetingsController } from './meetings.controller';

describe('MeetingsController', () => {
  const mockService = {
    create: jest.fn(),
    findAll: jest.fn(),
    findById: jest.fn(),
    addActionItem: jest.fn(),
    updateActionItem: jest.fn(),
  };
  let controller: MeetingsController;

  const reqWithUser = (userId: string) => ({ user: { userId } } as never);

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new MeetingsController(mockService as never);
  });

  it('create calls service.create with the authenticated user id and dto', async () => {
    mockService.create.mockResolvedValue({});
    const dto = { title: 'Standup', scheduledAt: '2026-02-01T10:00:00.000Z' };

    await controller.create(reqWithUser('user-1'), dto as never);

    expect(mockService.create).toHaveBeenCalledWith('user-1', dto);
  });

  it('findAll calls service.findAll with the query', async () => {
    mockService.findAll.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
    const query = { page: 1, pageSize: 20 };

    await controller.findAll(query as never);

    expect(mockService.findAll).toHaveBeenCalledWith(query);
  });

  it('findOne calls service.findById with the param id', async () => {
    mockService.findById.mockResolvedValue({});

    await controller.findOne('meet-1');

    expect(mockService.findById).toHaveBeenCalledWith('meet-1');
  });

  it('addActionItem calls service.addActionItem with the param id and dto', async () => {
    mockService.addActionItem.mockResolvedValue({});
    const dto = { description: 'Follow up' };

    await controller.addActionItem('meet-1', dto as never);

    expect(mockService.addActionItem).toHaveBeenCalledWith('meet-1', dto);
  });

  it('updateActionItem calls service.updateActionItem with the action item id and dto', async () => {
    mockService.updateActionItem.mockResolvedValue({});
    const dto = { status: 'DONE' };

    await controller.updateActionItem('ai-1', dto as never);

    expect(mockService.updateActionItem).toHaveBeenCalledWith('ai-1', dto);
  });
});
