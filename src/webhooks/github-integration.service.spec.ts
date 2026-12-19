import { NotFoundException } from '@nestjs/common';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { GithubIntegrationService } from './github-integration.service';

const now = new Date('2026-12-19T10:00:00Z');
const user = {
  userId: 'user-1',
  permissions: ['product.read'],
  scopeDivisions: ['Engineering'],
} as AuthenticatedUser;
const repository = {
  id: 'repo-1',
  productId: 'product-1',
  repositoryUrl: 'https://github.com/indus-dynamics/indus-chain',
  repositoryOwner: 'indus-dynamics',
  repositoryName: 'indus-chain',
  defaultBranch: 'main',
  integrationStatus: 'SYNCED',
  lastSyncedAt: now,
};
const pullRequest = {
  id: 'pr-1',
  repositoryId: repository.id,
  externalId: '123',
  number: 7,
  title: 'Add login',
  state: 'open',
  headSha: 'abc123',
  baseBranch: 'main',
  taskId: 'task-1',
  updatedAt: now,
};
const branch = {
  id: 'branch-1',
  repositoryId: repository.id,
  name: 'main',
  headSha: 'abc123',
  taskId: null,
  updatedAt: now,
};

function setup() {
  const prisma = {
    integrationConnection: {
      findUnique: jest.fn().mockResolvedValue({
        provider: 'github',
        status: 'CONNECTED',
        lastSyncedAt: now,
        lastError: null,
      }),
    },
    productRepository: {
      findMany: jest.fn().mockResolvedValue([repository]),
      findFirst: jest.fn().mockResolvedValue({ id: repository.id }),
    },
    githubPullRequest: {
      findMany: jest.fn().mockResolvedValue([pullRequest]),
    },
    githubBranch: {
      findMany: jest.fn().mockResolvedValue([branch]),
    },
  };
  const products = {
    requireProductAccess: jest.fn().mockResolvedValue({ orgId: 'org-1' }),
  };
  const service = new GithubIntegrationService(prisma as never, products as never);
  return { service, prisma, products };
}

describe('GithubIntegrationService', () => {
  it('returns the GitHub connection status without credentials', async () => {
    const { service, prisma } = setup();

    await expect(service.status()).resolves.toEqual({
      provider: 'github',
      status: 'CONNECTED',
      lastSyncedAt: now.toISOString(),
      lastError: null,
    });
    expect(prisma.integrationConnection.findUnique).toHaveBeenCalledWith({
      where: { provider: 'github' },
      select: {
        provider: true,
        status: true,
        lastSyncedAt: true,
        lastError: true,
      },
    });
  });

  it('lists repositories only after product access is confirmed', async () => {
    const { service, prisma, products } = setup();

    await expect(service.repositories(user, { productId: 'product-1' })).resolves.toEqual(
      {
        data: [
          expect.objectContaining({
            repositoryOwner: 'indus-dynamics',
            repositoryName: 'indus-chain',
            integrationStatus: 'SYNCED',
          }),
        ],
      },
    );
    expect(products.requireProductAccess).toHaveBeenCalledWith(
      user,
      'product-1',
      'product.read',
    );
    expect(prisma.productRepository.findMany).toHaveBeenCalledWith({
      where: { productId: 'product-1', deletedAt: null },
      orderBy: [{ repositoryOwner: 'asc' }, { repositoryName: 'asc' }],
    });
  });

  it('filters PR references by repository and hides a cross-product repository', async () => {
    const { service, prisma } = setup();

    await expect(
      service.pullRequests(user, {
        productId: 'product-1',
        repositoryId: repository.id,
      }),
    ).resolves.toEqual({
      data: [
        expect.objectContaining({
          externalId: '123',
          number: 7,
          taskId: 'task-1',
        }),
      ],
    });
    expect(prisma.githubPullRequest.findMany).toHaveBeenCalledWith({
      where: {
        repository: { productId: 'product-1', deletedAt: null },
        repositoryId: repository.id,
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    });

    prisma.productRepository.findFirst.mockResolvedValue(null);
    await expect(
      service.pullRequests(user, {
        productId: 'product-1',
        repositoryId: repository.id,
      }),
    ).rejects.toThrow(NotFoundException);
  });

  it('lists branch references for a scoped repository', async () => {
    const { service, prisma } = setup();

    await expect(
      service.branches(user, {
        productId: 'product-1',
        repositoryId: repository.id,
      }),
    ).resolves.toEqual({
      data: [
        expect.objectContaining({
          name: 'main',
          headSha: 'abc123',
          taskId: null,
        }),
      ],
    });
    expect(prisma.githubBranch.findMany).toHaveBeenCalledWith({
      where: {
        repository: { productId: 'product-1', deletedAt: null },
        repositoryId: repository.id,
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  });
});
