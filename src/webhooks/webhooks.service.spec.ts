import { InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { WebhooksService } from './webhooks.service';

describe('WebhooksService', () => {
  const mockPrisma = {
    organization: { findFirst: jest.fn() },
    webhook: {
      create: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    webhookDelivery: { create: jest.fn() },
  };
  let service: WebhooksService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new WebhooksService(mockPrisma as never);
  });

  describe('create', () => {
    it('creates a webhook with a generated secret under the organization', async () => {
      mockPrisma.organization.findFirst.mockResolvedValue({ id: 'org-1' });
      mockPrisma.webhook.create.mockImplementation(({ data }) =>
        Promise.resolve({ id: 'hook-1', ...data }),
      );

      const result = await service.create({
        url: 'https://example.com/hook',
        events: ['task.assigned'],
      });

      expect(mockPrisma.webhook.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          orgId: 'org-1',
          url: 'https://example.com/hook',
          events: ['task.assigned'],
        }),
      });
      expect(result.secret).toEqual(expect.any(String));
      expect(result.secret.length).toBeGreaterThanOrEqual(32);
    });

    it('throws a clear 500 when no organization is configured', async () => {
      mockPrisma.organization.findFirst.mockResolvedValue(null);

      await expect(
        service.create({ url: 'https://example.com/hook', events: ['task.assigned'] }),
      ).rejects.toThrow(InternalServerErrorException);
    });
  });

  describe('findAll', () => {
    it('redacts the secret from every row', async () => {
      mockPrisma.webhook.findMany.mockResolvedValue([
        {
          id: 'hook-1',
          url: 'https://example.com',
          secret: 'top-secret',
          events: ['task.assigned'],
        },
      ]);

      const result = await service.findAll();

      expect(result).toEqual([
        { id: 'hook-1', url: 'https://example.com', events: ['task.assigned'] },
      ]);
      expect(JSON.stringify(result)).not.toContain('top-secret');
    });
  });

  describe('update', () => {
    it('throws 404 for a missing or soft-deleted webhook', async () => {
      mockPrisma.webhook.findFirst.mockResolvedValue(null);

      await expect(service.update('missing', { active: false })).rejects.toThrow(
        NotFoundException,
      );
      expect(mockPrisma.webhook.update).not.toHaveBeenCalled();
    });

    it('updates and redacts the secret', async () => {
      mockPrisma.webhook.findFirst.mockResolvedValue({ id: 'hook-1' });
      mockPrisma.webhook.update.mockResolvedValue({
        id: 'hook-1',
        active: false,
        secret: 'top-secret',
      });

      const result = await service.update('hook-1', { active: false });

      expect(mockPrisma.webhook.update).toHaveBeenCalledWith({
        where: { id: 'hook-1' },
        data: { url: undefined, events: undefined, active: false },
      });
      expect(result).toEqual({ id: 'hook-1', active: false });
    });
  });

  describe('remove', () => {
    it('throws 404 for a missing webhook', async () => {
      mockPrisma.webhook.findFirst.mockResolvedValue(null);

      await expect(service.remove('missing')).rejects.toThrow(NotFoundException);
    });

    it('soft-deletes and deactivates an existing webhook', async () => {
      mockPrisma.webhook.findFirst.mockResolvedValue({ id: 'hook-1' });
      mockPrisma.webhook.update.mockResolvedValue({});

      await service.remove('hook-1');

      expect(mockPrisma.webhook.update).toHaveBeenCalledWith({
        where: { id: 'hook-1' },
        data: { deletedAt: expect.any(Date), active: false },
      });
    });
  });

  describe('findActiveSubscribers', () => {
    it('queries active, non-deleted webhooks subscribed to the event', async () => {
      mockPrisma.webhook.findMany.mockResolvedValue([{ id: 'hook-1' }]);

      const result = await service.findActiveSubscribers('task.assigned');

      expect(mockPrisma.webhook.findMany).toHaveBeenCalledWith({
        where: { deletedAt: null, active: true, events: { has: 'task.assigned' } },
      });
      expect(result).toEqual([{ id: 'hook-1' }]);
    });
  });
});
