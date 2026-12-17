import { UsersService } from './users.service';

describe('UsersService.updateNotificationPreferences', () => {
  const mockPrisma = {
    user: { update: jest.fn() },
  };
  let service: UsersService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new UsersService(
      mockPrisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
  });

  it('persists mutedCategories into the user.notification_preferences JSON column', async () => {
    mockPrisma.user.update.mockResolvedValue({
      notificationPreferences: {
        mutedCategories: ['ANNOUNCEMENT'],
        emailOptOutCategories: [],
      },
    });

    const result = await service.updateNotificationPreferences('user-1', {
      mutedCategories: ['ANNOUNCEMENT'],
    } as never);

    expect(mockPrisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: {
        notificationPreferences: {
          mutedCategories: ['ANNOUNCEMENT'],
          emailOptOutCategories: [],
        },
      },
    });
    expect(result).toEqual({
      mutedCategories: ['ANNOUNCEMENT'],
      emailOptOutCategories: [],
    });
  });

  it('persists emailOptOutCategories alongside mutedCategories when given', async () => {
    mockPrisma.user.update.mockResolvedValue({
      notificationPreferences: {
        mutedCategories: [],
        emailOptOutCategories: ['TASK_REOPENED'],
      },
    });

    await service.updateNotificationPreferences('user-1', {
      mutedCategories: [],
      emailOptOutCategories: ['TASK_REOPENED'],
    } as never);

    expect(mockPrisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: {
        notificationPreferences: {
          mutedCategories: [],
          emailOptOutCategories: ['TASK_REOPENED'],
        },
      },
    });
  });
});
