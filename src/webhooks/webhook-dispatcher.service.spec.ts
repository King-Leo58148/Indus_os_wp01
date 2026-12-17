import { createHmac } from 'node:crypto';
import { DomainEvent } from '../contracts/interfaces';
import { WebhookDispatcherService } from './webhook-dispatcher.service';
import { WEBHOOK_EVENT_NAMES } from './dto/webhooks.dto';

describe('WebhookDispatcherService', () => {
  const subscribedHandlers = new Map<string, (event: DomainEvent) => Promise<void>>();
  const mockEventBus = {
    subscribe: jest.fn(
      (eventName: string, handler: (event: DomainEvent) => Promise<void>) => {
        subscribedHandlers.set(eventName, handler);
      },
    ),
  };
  const mockWebhooksService = {
    findActiveSubscribers: jest.fn(),
    recordDelivery: jest.fn(),
  };
  let dispatcher: WebhookDispatcherService;
  let fetchSpy: jest.SpiedFunction<typeof fetch>;

  const sampleEvent: DomainEvent = {
    eventName: 'task.assigned',
    recordId: 'task-1',
    actorId: 'user-1',
    timestamp: '2026-12-17T00:00:00.000Z',
    correlationId: 'corr-1',
    idempotencyKey: 'idem-1',
    orgId: 'org-1',
    schemaVersion: '1.0',
    payload: { assigneeId: 'user-2' },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    subscribedHandlers.clear();
    dispatcher = new WebhookDispatcherService(
      mockEventBus as never,
      mockWebhooksService as never,
    );
    fetchSpy = jest.spyOn(global, 'fetch');
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it('subscribes to every webhook-eligible domain event on module init', () => {
    dispatcher.onModuleInit();

    expect(mockEventBus.subscribe).toHaveBeenCalledTimes(WEBHOOK_EVENT_NAMES.length);
    for (const eventName of WEBHOOK_EVENT_NAMES) {
      expect(subscribedHandlers.has(eventName)).toBe(true);
    }
  });

  it('delivers a correctly signed POST to each active subscriber and records success', async () => {
    const webhook = { id: 'hook-1', url: 'https://example.com/hook', secret: 'shh' };
    mockWebhooksService.findActiveSubscribers.mockResolvedValue([webhook]);
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      text: () => Promise.resolve('ok'),
    } as Response);

    dispatcher.onModuleInit();
    await subscribedHandlers.get('task.assigned')!(sampleEvent);

    expect(mockWebhooksService.findActiveSubscribers).toHaveBeenCalledWith(
      'task.assigned',
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe(webhook.url);
    expect(init?.method).toBe('POST');

    const headers = init?.headers as Record<string, string>;
    expect(headers['X-Indus-Event']).toBe('task.assigned');
    const expectedSignature = createHmac('sha256', webhook.secret)
      .update(init?.body as string)
      .digest('hex');
    expect(headers['X-Indus-Signature']).toBe(`sha256=${expectedSignature}`);

    expect(mockWebhooksService.recordDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        webhookId: 'hook-1',
        eventType: 'task.assigned',
        statusCode: 200,
        success: true,
      }),
    );
  });

  it('records a failed delivery instead of throwing when the POST errors', async () => {
    const webhook = { id: 'hook-1', url: 'https://example.com/hook', secret: 'shh' };
    mockWebhooksService.findActiveSubscribers.mockResolvedValue([webhook]);
    fetchSpy.mockRejectedValue(new Error('ECONNREFUSED'));

    dispatcher.onModuleInit();
    await subscribedHandlers.get('task.assigned')!(sampleEvent);

    expect(mockWebhooksService.recordDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        webhookId: 'hook-1',
        statusCode: null,
        success: false,
        response: 'ECONNREFUSED',
      }),
    );
  });

  it('does nothing (no fetch) when no webhook subscribes to the event', async () => {
    mockWebhooksService.findActiveSubscribers.mockResolvedValue([]);

    dispatcher.onModuleInit();
    await subscribedHandlers.get('task.assigned')!(sampleEvent);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(mockWebhooksService.recordDelivery).not.toHaveBeenCalled();
  });
});
