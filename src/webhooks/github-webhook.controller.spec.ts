import { GithubWebhookController } from './github-webhook.controller';

describe('GithubWebhookController', () => {
  const githubWebhook = { handleDelivery: jest.fn() };
  const controller = new GithubWebhookController(githubWebhook as never);

  beforeEach(() => jest.clearAllMocks());

  it('passes the raw body, signature, event type and delivery id on', async () => {
    const rawBody = Buffer.from('{}');
    const req = { rawBody } as never;

    await controller.handleDelivery(req, 'sha256=abc', 'pull_request', 'delivery-1');

    expect(githubWebhook.handleDelivery).toHaveBeenCalledWith(
      rawBody,
      'sha256=abc',
      'pull_request',
      'delivery-1',
    );
  });
});
