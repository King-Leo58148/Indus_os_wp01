import { WebhookRetryService } from './webhook-retry.service';

describe('WebhookRetryService', () => {
  const mockWebhooksService = {
    findDueRetries: jest.fn(),
    recordRetryResult: jest.fn(),
  };
  let service: WebhookRetryService;
  let fetchSpy: jest.SpiedFunction<typeof fetch>;

  const delivery = {
    id: 'delivery-1',
    webhookId: 'hook-1',
    eventType: 'task.assigned',
    payload: { foo: 'bar' },
    attempt: 1,
    webhook: { id: 'hook-1', url: 'https://example.com/hook', secret: 'shh' },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new WebhookRetryService(mockWebhooksService as never);
    fetchSpy = jest.spyOn(global, 'fetch');
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it('does nothing when no retry is due', async () => {
    mockWebhooksService.findDueRetries.mockResolvedValue([]);

    await service.sweep();

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(mockWebhooksService.recordRetryResult).not.toHaveBeenCalled();
  });

  it('resends the stored payload and records a successful retry', async () => {
    mockWebhooksService.findDueRetries.mockResolvedValue([delivery]);
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      text: () => Promise.resolve('ok'),
    } as Response);

    await service.sweep();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe(delivery.webhook.url);
    expect(JSON.parse(init?.body as string)).toEqual(delivery.payload);

    expect(mockWebhooksService.recordRetryResult).toHaveBeenCalledWith(
      'delivery-1',
      1,
      expect.objectContaining({ statusCode: 200, success: true }),
    );
  });

  it('records a failed retry without throwing', async () => {
    mockWebhooksService.findDueRetries.mockResolvedValue([delivery]);
    fetchSpy.mockRejectedValue(new Error('ECONNREFUSED'));

    await service.sweep();

    expect(mockWebhooksService.recordRetryResult).toHaveBeenCalledWith(
      'delivery-1',
      1,
      expect.objectContaining({
        statusCode: null,
        success: false,
        response: 'ECONNREFUSED',
      }),
    );
  });

  it('clears the sweep timer on module destroy', () => {
    const clearIntervalSpy = jest.spyOn(global, 'clearInterval');

    service.onModuleInit();
    service.onModuleDestroy();

    expect(clearIntervalSpy).toHaveBeenCalled();
    clearIntervalSpy.mockRestore();
  });
});
