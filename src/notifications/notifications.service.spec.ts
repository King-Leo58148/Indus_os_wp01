import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DomainEvent } from '../contracts/interfaces';
import { NotificationsService } from './notifications.service';

function uniqueConstraintError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: '5.22.0',
  });
}

function sampleEvent(overrides: Partial<DomainEvent> = {}): DomainEvent {
  return {
    eventName: 'task.assigned',
    recordId: 'task-1',
    actorId: 'user-1',
    timestamp: '2026-12-11T00:00:00.000Z',
    correlationId: 'corr-1',
    idempotencyKey: 'idem-1',
    orgId: 'org-1',
    schemaVersion: '1.0',
    payload: {},
    ...overrides,
  };
}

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
  const mockEmailSender = { send: jest.fn() };
  let service: NotificationsService;

  beforeEach(() => {
    jest.resetAllMocks();
    mockPrisma.user.findUnique.mockResolvedValue({
      email: 'user1@example.com',
      notificationPreferences: {},
    });
    service = new NotificationsService(
      mockPrisma as never,
      mockAuditWriter as never,
      mockEmailSender as never,
    );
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

  describe('publishFromEvent', () => {
    it('creates a notification with the event idempotencyKey and writes an audit record', async () => {
      mockPrisma.notification.create.mockResolvedValue({});
      mockAuditWriter.write.mockResolvedValue(undefined);
      const event = sampleEvent();

      await service.publishFromEvent(event, {
        category: 'TASK_ASSIGNED',
        title: 't',
        message: 'm',
      });

      expect(mockPrisma.notification.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          recipientUserId: 'user-1',
          category: 'TASK_ASSIGNED',
          title: 't',
          message: 'm',
          idempotencyKey: 'idem-1',
        }),
      });
      expect(mockAuditWriter.write).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: 'user-1',
          actionType: 'NOTIFICATION_CREATED',
          affectedEntity: 'notifications',
          affectedRecordId: 'task-1',
          result: 'SUCCESS',
          correlationId: 'corr-1',
        }),
      );
    });

    it('swallows a duplicate idempotencyKey (P2002) without writing audit or throwing', async () => {
      mockPrisma.notification.create.mockRejectedValue(uniqueConstraintError());
      const event = sampleEvent();

      await expect(
        service.publishFromEvent(event, { category: 'TASK_ASSIGNED', title: 't', message: 'm' }),
      ).resolves.toBeUndefined();

      expect(mockAuditWriter.write).not.toHaveBeenCalled();
    });

    it('rethrows a non-duplicate database error', async () => {
      mockPrisma.notification.create.mockRejectedValue(new Error('connection lost'));
      const event = sampleEvent();

      await expect(
        service.publishFromEvent(event, { category: 'TASK_ASSIGNED', title: 't', message: 'm' }),
      ).rejects.toThrow('connection lost');
    });

    it('notifies mapping.recipientUserId instead of the actor when given one', async () => {
      mockPrisma.notification.create.mockResolvedValue({});
      mockAuditWriter.write.mockResolvedValue(undefined);
      // actorId is who assigned the task; assignee-2 is who should be notified.
      const event = sampleEvent({ actorId: 'assigner-1' });

      await service.publishFromEvent(event, {
        category: 'TASK_ASSIGNED',
        title: 't',
        message: 'm',
        recipientUserId: 'assignee-2',
      });

      expect(mockPrisma.user.findUnique).toHaveBeenCalledWith({ where: { id: 'assignee-2' } });
      expect(mockPrisma.notification.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ recipientUserId: 'assignee-2' }),
      });
      // The audit record still names who acted, not who got notified.
      expect(mockAuditWriter.write).toHaveBeenCalledWith(
        expect.objectContaining({ actorId: 'assigner-1' }),
      );
    });
    it('sends nothing when the named recipient is the actor (self-assign)', async () => {
      const event = sampleEvent({ actorId: 'user-1' });

      await service.publishFromEvent(event, {
        category: 'TASK_ASSIGNED',
        title: 't',
        message: 'm',
        recipientUserId: 'user-1',
      });

      expect(mockPrisma.notification.create).not.toHaveBeenCalled();
      expect(mockAuditWriter.write).not.toHaveBeenCalled();
      expect(mockEmailSender.send).not.toHaveBeenCalled();
    });

    it('sends nothing, and looks nobody up, when the recipient is null', async () => {
      await service.publishFromEvent(sampleEvent({ actorId: 'github:octocat' }), {
        category: 'PROJECT_UPDATE',
        title: 't',
        message: 'm',
        recipientUserId: null,
      });

      expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
      expect(mockPrisma.notification.create).not.toHaveBeenCalled();
      expect(mockAuditWriter.write).not.toHaveBeenCalled();
    });

    it('links the notice to the mapping reference when given one', async () => {
      mockPrisma.notification.create.mockResolvedValue({});
      mockAuditWriter.write.mockResolvedValue(undefined);

      await service.publishFromEvent(sampleEvent({ eventName: 'approval.requested' }), {
        category: 'APPROVAL_REQUEST',
        title: 't',
        message: 'm',
        recipientUserId: 'approver-2',
        referenceEntity: 'approvals',
        referenceId: 'approval-9',
      });

      expect(mockPrisma.notification.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ referenceEntity: 'approvals', referenceId: 'approval-9' }),
      });
    });
  });

  describe('mute preferences', () => {
    it('publish() does not create a row when the recipient has muted that category', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        notificationPreferences: { mutedCategories: ['ANNOUNCEMENT'] },
      });

      await service.publish({
        recipientUserId: 'user-1',
        category: 'ANNOUNCEMENT',
        title: 't',
        message: 'm',
      });

      expect(mockPrisma.notification.create).not.toHaveBeenCalled();
    });

    it('publish() creates a row when the category is not muted', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ notificationPreferences: {} });
      mockPrisma.notification.create.mockResolvedValue({});

      await service.publish({
        recipientUserId: 'user-1',
        category: 'TASK_ASSIGNED',
        title: 't',
        message: 'm',
      });

      expect(mockPrisma.notification.create).toHaveBeenCalled();
    });

    it('publishFromEvent() does not create a row or write audit when the recipient has muted that category', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        notificationPreferences: { mutedCategories: ['TASK_ASSIGNED'] },
      });
      const event = sampleEvent();

      await service.publishFromEvent(event, {
        category: 'TASK_ASSIGNED',
        title: 't',
        message: 'm',
      });

      expect(mockPrisma.notification.create).not.toHaveBeenCalled();
      expect(mockAuditWriter.write).not.toHaveBeenCalled();
    });
  });

  describe('email routing', () => {
    it('publish() emails the recipient for an unmuted, non-opted-out category', async () => {
      mockPrisma.notification.create.mockResolvedValue({});

      await service.publish({
        recipientUserId: 'user-1',
        category: 'TASK_ASSIGNED',
        title: 'New task',
        message: 'You have a new task',
      });

      expect(mockEmailSender.send).toHaveBeenCalledWith({
        to: 'user1@example.com',
        subject: 'New task',
        textBody: 'You have a new task',
      });
    });

    it('publish() does not email when the category is opted out of email only', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        email: 'user1@example.com',
        notificationPreferences: { emailOptOutCategories: ['TASK_ASSIGNED'] },
      });
      mockPrisma.notification.create.mockResolvedValue({});

      await service.publish({
        recipientUserId: 'user-1',
        category: 'TASK_ASSIGNED',
        title: 't',
        message: 'm',
      });

      expect(mockPrisma.notification.create).toHaveBeenCalled();
      expect(mockEmailSender.send).not.toHaveBeenCalled();
    });

    it('publishFromEvent() emails the recipient after creating the notification', async () => {
      mockPrisma.notification.create.mockResolvedValue({});
      const event = sampleEvent();

      await service.publishFromEvent(event, {
        category: 'TASK_REOPENED' as never,
        title: 'Task reopened',
        message: 'Task task-1 was reopened.',
      });

      expect(mockEmailSender.send).toHaveBeenCalledWith({
        to: 'user1@example.com',
        subject: 'Task reopened',
        textBody: 'Task task-1 was reopened.',
      });
    });

    it('does not email when the recipient has no email on file', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ notificationPreferences: {} });
      mockPrisma.notification.create.mockResolvedValue({});

      await service.publish({
        recipientUserId: 'user-1',
        category: 'TASK_ASSIGNED',
        title: 't',
        message: 'm',
      });

      expect(mockEmailSender.send).not.toHaveBeenCalled();
    });

    it('a failing email send is logged and does not throw', async () => {
      mockPrisma.notification.create.mockResolvedValue({});
      mockEmailSender.send.mockRejectedValue(new Error('smtp down'));

      await expect(
        service.publish({
          recipientUserId: 'user-1',
          category: 'TASK_ASSIGNED',
          title: 't',
          message: 'm',
        }),
      ).resolves.toBeUndefined();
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
