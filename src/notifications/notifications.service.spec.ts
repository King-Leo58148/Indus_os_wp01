import { NotFoundException } from '@nestjs/common';
import { NotificationsService } from './notifications.service';

describe('NotificationsService', () => {
  const mockPrisma = {
    notification: {
      create: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      updateMany: jest.fn(),
    },
    user: {
      findUnique: jest.fn(),
    },
  };
  const mockAuditWriter = { write: jest.fn() };
  let service: NotificationsService;

  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.user.findUnique.mockResolvedValue({ notificationPreferences: {} });
    service = new NotificationsService(mockPrisma as never, mockAuditWriter as never);
  });

  describe('publish', () => {
    it('creates a notifications row for the given recipient and category', async () => {
      mockPrisma.notification.create.mockResolvedValue({});

      await service.publish({
        recipientUserId: 'user-1',
        category: 'TASK_ASSIGNED',
        title: 'New task',
        message: 'You have a new task',
      });

      expect(mockPrisma.notification.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          recipientUserId: 'user-1',
          category: 'TASK_ASSIGNED',
          title: 'New task',
          message: 'You have a new task',
        }),
      });
    });
  });

  describe('findForUser', () => {
    it('scopes results to the given userId and paginates with page/pageSize', async () => {
      mockPrisma.notification.findMany.mockResolvedValue([]);
      mockPrisma.notification.count.mockResolvedValue(0);

      await service.findForUser('user-1', { page: 2, pageSize: 10 });

      expect(mockPrisma.notification.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { recipientUserId: 'user-1' },
          skip: 10,
          take: 10,
        }),
      );
      expect(mockPrisma.notification.count).toHaveBeenCalledWith({
        where: { recipientUserId: 'user-1' },
      });
    });

    it('filters to unread only when unreadOnly is true', async () => {
      mockPrisma.notification.findMany.mockResolvedValue([]);
      mockPrisma.notification.count.mockResolvedValue(0);

      await service.findForUser('user-1', { page: 1, pageSize: 20, unreadOnly: true });

      expect(mockPrisma.notification.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { recipientUserId: 'user-1', isRead: false },
        }),
      );
    });
  });

  describe('markRead', () => {
    it('sets isRead and readAt for a notification owned by the user', async () => {
      mockPrisma.notification.updateMany.mockResolvedValue({ count: 1 });

      await expect(service.markRead('user-1', 'notif-1')).resolves.toBeUndefined();

      expect(mockPrisma.notification.updateMany).toHaveBeenCalledWith({
        where: { id: 'notif-1', recipientUserId: 'user-1' },
        data: { isRead: true, readAt: expect.any(Date) },
      });
    });

    it('throws NotFoundException when the notification does not exist or belongs to another user', async () => {
      mockPrisma.notification.updateMany.mockResolvedValue({ count: 0 });

      await expect(service.markRead('user-1', 'notif-404')).rejects.toThrow(NotFoundException);
    });
  });
});
