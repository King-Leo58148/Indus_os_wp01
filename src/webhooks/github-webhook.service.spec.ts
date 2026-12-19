import {
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { GithubWebhookService } from './github-webhook.service';

const SECRET = 'test-secret';
const BODY = Buffer.from(
  JSON.stringify({
    action: 'opened',
    repository: {
      full_name: 'indus-dynamics/indus-chain',
    },
    pull_request: {
      id: 123,
      number: 7,
      title: 'Add login',
      state: 'open',
      body: 'task_id: 39b48dd1-0911-45b7-8fd1-1f12a95dbe21',
      head: { sha: 'abc123', ref: 'feature/login' },
      base: { ref: 'main' },
    },
    sender: { login: 'octocat' },
  }),
);
const SIGNATURE = `sha256=${createHmac('sha256', SECRET).update(BODY).digest('hex')}`;
const connectionRow = { id: 'conn-1', provider: 'github', status: 'CONNECTED' };

function setup() {
  const tx = {
    githubWebhookDelivery: {
      create: jest.fn().mockResolvedValue({ id: 'delivery-row-1' }),
    },
    integrationConnection: {
      upsert: jest.fn().mockResolvedValue(connectionRow),
    },
    productRepository: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'repo-1',
          product: { orgId: 'org-1' },
        },
      ]),
      update: jest.fn(),
    },
    githubPullRequest: { upsert: jest.fn() },
    githubCommit: { upsert: jest.fn() },
    githubBranch: { upsert: jest.fn() },
    task: {
      findFirst: jest.fn().mockResolvedValue({
        id: '39b48dd1-0911-45b7-8fd1-1f12a95dbe21',
      }),
    },
  };
  const prisma = {
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
  };
  const config = { get: jest.fn().mockReturnValue(SECRET) };
  const audit = { write: jest.fn() };
  const eventBus = { emit: jest.fn() };
  const service = new GithubWebhookService(
    prisma as never,
    config as never,
    audit,
    eventBus,
  );
  return { service, prisma, tx, config, audit, eventBus };
}

describe('GithubWebhookService.handleDelivery', () => {
  it('upserts the github connection and audits on a valid signature', async () => {
    const { service, tx, audit, eventBus } = setup();

    const result = await service.handleDelivery(
      BODY,
      SIGNATURE,
      'pull_request',
      'delivery-1',
    );

    expect(result).toEqual({ received: true });
    expect(tx.integrationConnection.upsert).toHaveBeenCalledWith({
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
    expect(tx.githubPullRequest.upsert).toHaveBeenCalledWith({
      where: {
        repositoryId_externalId: {
          repositoryId: 'repo-1',
          externalId: '123',
        },
      },
      create: expect.objectContaining({
        number: 7,
        title: 'Add login',
        taskId: '39b48dd1-0911-45b7-8fd1-1f12a95dbe21',
      }),
      update: expect.objectContaining({
        number: 7,
        taskId: '39b48dd1-0911-45b7-8fd1-1f12a95dbe21',
      }),
    });
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventName: 'github.pull_request.updated',
        orgId: 'org-1',
        payload: expect.objectContaining({
          taskId: '39b48dd1-0911-45b7-8fd1-1f12a95dbe21',
          pullRequestNumber: 7,
        }),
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
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers 503 when GITHUB_WEBHOOK_SECRET is not configured', async () => {
    const { service, prisma, config } = setup();
    config.get.mockReturnValue(undefined);

    await expect(
      service.handleDelivery(BODY, SIGNATURE, 'pull_request', 'delivery-1'),
    ).rejects.toThrow(ServiceUnavailableException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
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

  it('returns success for a duplicate GitHub delivery ID', async () => {
    const { service, tx, audit, eventBus } = setup();
    tx.githubWebhookDelivery.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('duplicate', {
        code: 'P2002',
        clientVersion: '5.22.0',
      }),
    );

    await expect(
      service.handleDelivery(BODY, SIGNATURE, 'pull_request', 'delivery-1'),
    ).resolves.toEqual({ received: true });
    expect(audit.write).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('persists push commits and maps task IDs from commit messages', async () => {
    const { service, tx } = setup();
    const pushBody = Buffer.from(
      JSON.stringify({
        repository: { full_name: 'indus-dynamics/indus-chain' },
        ref: 'refs/heads/main',
        after: 'abc123',
        commits: [
          {
            id: 'abc123',
            message: 'Fix login task_id: 39b48dd1-0911-45b7-8fd1-1f12a95dbe21',
          },
        ],
      }),
    );

    await service.handleDelivery(
      pushBody,
      `sha256=${createHmac('sha256', SECRET).update(pushBody).digest('hex')}`,
      'push',
      'delivery-push',
    );

    expect(tx.githubCommit.upsert).toHaveBeenCalledWith({
      where: {
        repositoryId_sha: {
          repositoryId: 'repo-1',
          sha: 'abc123',
        },
      },
      create: expect.objectContaining({
        taskId: '39b48dd1-0911-45b7-8fd1-1f12a95dbe21',
      }),
      update: expect.objectContaining({
        taskId: '39b48dd1-0911-45b7-8fd1-1f12a95dbe21',
      }),
    });
    expect(tx.githubBranch.upsert).toHaveBeenCalledWith({
      where: {
        repositoryId_name: {
          repositoryId: 'repo-1',
          name: 'main',
        },
      },
      create: expect.objectContaining({
        headSha: 'abc123',
        taskId: null,
      }),
      update: expect.objectContaining({
        headSha: 'abc123',
        taskId: null,
      }),
    });
  });
});
