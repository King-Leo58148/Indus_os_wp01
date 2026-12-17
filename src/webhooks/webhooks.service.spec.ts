import { InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { WebhooksService } from './webhooks.service';

describe('WebhooksService', () => {
  const mockPrisma = {
    organization: { findFirst: jest.fn() },
    webhook: {
      create: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    webhookDelivery: {
      create: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
    },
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

  describe('recordDelivery', () => {
    const baseInput = {
      webhookId: 'hook-1',
      eventType: 'task.assigned',
      payload: { foo: 'bar' },
      statusCode: 200,
      response: 'ok',
    };

    it('records a successful delivery as attempt 1 with no retry scheduled', async () => {
      await service.recordDelivery({ ...baseInput, success: true });

      expect(mockPrisma.webhookDelivery.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ attempt: 1, nextRetryAt: null, success: true }),
      });
    });

    it('schedules a retry about 1 minute out for a failed delivery', async () => {
      await service.recordDelivery({ ...baseInput, success: false });

      const { data } = mockPrisma.webhookDelivery.create.mock.calls[0][0];
      expect(data.attempt).toBe(1);
      expect(data.nextRetryAt).toBeInstanceOf(Date);
      const deltaMs = data.nextRetryAt.getTime() - Date.now();
      expect(deltaMs).toBeGreaterThan(55_000);
      expect(deltaMs).toBeLessThanOrEqual(60_000);
    });
  });

  describe('findDueRetries', () => {
    it('queries failed deliveries whose next retry is due, including the webhook', async () => {
      mockPrisma.webhookDelivery.findMany.mockResolvedValue([{ id: 'delivery-1' }]);
      const now = new Date('2026-12-17T18:00:00.000Z');

      const result = await service.findDueRetries(now);

      expect(mockPrisma.webhookDelivery.findMany).toHaveBeenCalledWith({
        where: { success: false, nextRetryAt: { lte: now } },
        include: { webhook: true },
      });
      expect(result).toEqual([{ id: 'delivery-1' }]);
    });
  });

  describe('recordRetryResult', () => {
    it('clears nextRetryAt and bumps attempt when the retry succeeds', async () => {
      await service.recordRetryResult('delivery-1', 1, {
        statusCode: 200,
        response: 'ok',
        success: true,
      });

      expect(mockPrisma.webhookDelivery.update).toHaveBeenCalledWith({
        where: { id: 'delivery-1' },
        data: expect.objectContaining({ attempt: 2, nextRetryAt: null, success: true }),
      });
    });

    it('schedules the next backoff step when the retry fails again', async () => {
      await service.recordRetryResult('delivery-1', 1, {
        statusCode: null,
        response: 'ECONNREFUSED',
        success: false,
      });

      const { data } = mockPrisma.webhookDelivery.update.mock.calls[0][0];
      expect(data.attempt).toBe(2);
      expect(data.nextRetryAt).toBeInstanceOf(Date);
      const deltaMs = data.nextRetryAt.getTime() - Date.now();
      expect(deltaMs).toBeGreaterThan(4 * 60_000);
      expect(deltaMs).toBeLessThanOrEqual(5 * 60_000);
    });

    it('gives up (no further nextRetryAt) once the backoff schedule is exhausted', async () => {
      await service.recordRetryResult('delivery-1', 5, {
        statusCode: null,
        response: 'ECONNREFUSED',
        success: false,
      });

      expect(mockPrisma.webhookDelivery.update).toHaveBeenCalledWith({
        where: { id: 'delivery-1' },
        data: expect.objectContaining({ attempt: 6, nextRetryAt: null }),
      });
    });
  });

  describe('findDeliveries', () => {
    it('throws 404 for an unknown webhook', async () => {
      mockPrisma.webhook.findUnique.mockResolvedValue(null);

      await expect(service.findDeliveries('missing')).rejects.toThrow(NotFoundException);
      expect(mockPrisma.webhookDelivery.findMany).not.toHaveBeenCalled();
    });

    it('returns up to 50 deliveries, newest first', async () => {
      mockPrisma.webhook.findUnique.mockResolvedValue({ id: 'hook-1' });
      mockPrisma.webhookDelivery.findMany.mockResolvedValue([{ id: 'delivery-1' }]);

      const result = await service.findDeliveries('hook-1');

      expect(mockPrisma.webhookDelivery.findMany).toHaveBeenCalledWith({
        where: { webhookId: 'hook-1' },
        orderBy: { attemptedAt: 'desc' },
        take: 50,
      });
      expect(result).toEqual([{ id: 'delivery-1' }]);
    });
  });
});
