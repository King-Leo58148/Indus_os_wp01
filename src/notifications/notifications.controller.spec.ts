import { NotificationsController } from './notifications.controller';

describe('NotificationsController', () => {
  const mockNotificationsService = {
    findForUser: jest.fn(),
    markRead: jest.fn(),
  };
  let controller: NotificationsController;

  const reqWithUser = (userId: string) =>
    ({ user: { userId } } as never);

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new NotificationsController(mockNotificationsService as never);
  });

  it('getAll calls service.findForUser with the authenticated user id and query', async () => {
    mockNotificationsService.findForUser.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
    const query = { page: 1, pageSize: 20 };

    await controller.getAll(reqWithUser('user-1'), query as never);

    expect(mockNotificationsService.findForUser).toHaveBeenCalledWith('user-1', query);
  });

  it('markRead calls service.markRead with the authenticated user id and param id', async () => {
    mockNotificationsService.markRead.mockResolvedValue(undefined);

    await controller.markRead(reqWithUser('user-1'), 'notif-1');

    expect(mockNotificationsService.markRead).toHaveBeenCalledWith('user-1', 'notif-1');
  });
});
