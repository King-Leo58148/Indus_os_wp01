import {
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { GithubWebhookService } from './github-webhook.service';

const SECRET = 'test-secret';
const BODY = Buffer.from(JSON.stringify({ action: 'opened' }));
const SIGNATURE = `sha256=${createHmac('sha256', SECRET).update(BODY).digest('hex')}`;
const connectionRow = { id: 'conn-1', provider: 'github', status: 'CONNECTED' };

function setup() {
  const prisma = {
    integrationConnection: { upsert: jest.fn().mockResolvedValue(connectionRow) },
  };
  const config = { get: jest.fn().mockReturnValue(SECRET) };
  const audit = { write: jest.fn() };
  const service = new GithubWebhookService(prisma as never, config as never, audit);
  return { service, prisma, config, audit };
}

describe('GithubWebhookService.handleDelivery', () => {
  it('upserts the github connection and audits on a valid signature', async () => {
    const { service, prisma, audit } = setup();

    const result = await service.handleDelivery(
      BODY,
      SIGNATURE,
      'pull_request',
      'delivery-1',
    );

    expect(result).toEqual({ received: true });
    expect(prisma.integrationConnection.upsert).toHaveBeenCalledWith({
      where: { provider: 'github' },
      create: { provider: 'github', status: 'CONNECTED', lastSyncedAt: expect.any(Date) },
      update: { status: 'CONNECTED', lastSyncedAt: expect.any(Date), lastError: null },
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: null,
        actionType: 'GITHUB_WEBHOOK_RECEIVED',
        affectedRecordId: 'conn-1',
        correlationId: 'delivery-1',
      }),
    );
  });

  it('answers 401 for a missing or invalid signature, without touching the DB', async () => {
    const { service, prisma } = setup();

    await expect(
      service.handleDelivery(BODY, 'sha256=wrong', 'pull_request', 'delivery-1'),
    ).rejects.toThrow(UnauthorizedException);
    await expect(
      service.handleDelivery(undefined, SIGNATURE, 'pull_request', 'delivery-1'),
    ).rejects.toThrow(UnauthorizedException);
    expect(prisma.integrationConnection.upsert).not.toHaveBeenCalled();
  });

  it('answers 503 when GITHUB_WEBHOOK_SECRET is not configured', async () => {
    const { service, prisma, config } = setup();
    config.get.mockReturnValue(undefined);

    await expect(
      service.handleDelivery(BODY, SIGNATURE, 'pull_request', 'delivery-1'),
    ).rejects.toThrow(ServiceUnavailableException);
    expect(prisma.integrationConnection.upsert).not.toHaveBeenCalled();
  });

  it('still succeeds when the audit write fails', async () => {
    const { service, audit } = setup();
    audit.write.mockRejectedValue(new Error('audit down'));
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation();

    await expect(
      service.handleDelivery(BODY, SIGNATURE, 'pull_request', 'delivery-1'),
    ).resolves.toEqual({ received: true });
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });
});
