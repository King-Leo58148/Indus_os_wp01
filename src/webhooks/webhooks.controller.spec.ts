import { WebhooksController } from './webhooks.controller';

describe('WebhooksController', () => {
  const mockWebhooksService = {
    findAll: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    remove: jest.fn(),
    findDeliveries: jest.fn(),
  };
  let controller: WebhooksController;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new WebhooksController(mockWebhooksService as never);
  });

  it('findAll calls service.findAll', async () => {
    mockWebhooksService.findAll.mockResolvedValue([]);
    await controller.findAll();
    expect(mockWebhooksService.findAll).toHaveBeenCalledWith();
  });

  it('create calls service.create with the dto', async () => {
    mockWebhooksService.create.mockResolvedValue({});
    const dto = { url: 'https://example.com/hook', events: ['task.assigned'] };

    await controller.create(dto as never);

    expect(mockWebhooksService.create).toHaveBeenCalledWith(dto);
  });

  it('update calls service.update with the param id and dto', async () => {
    mockWebhooksService.update.mockResolvedValue({});
    const dto = { active: false };

    await controller.update('hook-1', dto as never);

    expect(mockWebhooksService.update).toHaveBeenCalledWith('hook-1', dto);
  });

  it('remove calls service.remove with the param id', async () => {
    mockWebhooksService.remove.mockResolvedValue(undefined);

    await controller.remove('hook-1');

    expect(mockWebhooksService.remove).toHaveBeenCalledWith('hook-1');
  });

  it('findDeliveries calls service.findDeliveries with the param id', async () => {
    mockWebhooksService.findDeliveries.mockResolvedValue([]);

    await controller.findDeliveries('hook-1');

    expect(mockWebhooksService.findDeliveries).toHaveBeenCalledWith('hook-1');
  });
});
