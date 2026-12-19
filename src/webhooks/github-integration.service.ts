import { Injectable, NotFoundException } from '@nestjs/common';
import { GithubBranch, GithubPullRequest, ProductRepository } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { ProductsService } from '../products/products.service';
import {
  GithubIntegrationStatusDto,
  GithubBranchListDto,
  GithubBranchQueryDto,
  GithubPullRequestListDto,
  GithubPullRequestQueryDto,
  GithubRepositoryListDto,
  GithubRepositoryQueryDto,
} from './dto/github-integration.dto';

const toRepository = (
  repository: ProductRepository,
): GithubRepositoryListDto['data'][number] => ({
  id: repository.id,
  productId: repository.productId,
  repositoryUrl: repository.repositoryUrl,
  repositoryOwner: repository.repositoryOwner,
  repositoryName: repository.repositoryName,
  defaultBranch: repository.defaultBranch,
  integrationStatus: repository.integrationStatus,
  lastSyncedAt: repository.lastSyncedAt?.toISOString() ?? null,
});

const toPullRequest = (
  pullRequest: GithubPullRequest,
): GithubPullRequestListDto['data'][number] => ({
  id: pullRequest.id,
  repositoryId: pullRequest.repositoryId,
  externalId: pullRequest.externalId,
  number: pullRequest.number,
  title: pullRequest.title,
  state: pullRequest.state,
  headSha: pullRequest.headSha,
  baseBranch: pullRequest.baseBranch,
  taskId: pullRequest.taskId,
  updatedAt: pullRequest.updatedAt.toISOString(),
});

const toBranch = (branch: GithubBranch): GithubBranchListDto['data'][number] => ({
  id: branch.id,
  repositoryId: branch.repositoryId,
  name: branch.name,
  headSha: branch.headSha,
  taskId: branch.taskId,
  updatedAt: branch.updatedAt.toISOString(),
});

@Injectable()
export class GithubIntegrationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly products: ProductsService,
  ) {}

  async status(): Promise<GithubIntegrationStatusDto> {
    const connection = await this.prisma.integrationConnection.findUnique({
      where: { provider: 'github' },
      select: {
        provider: true,
        status: true,
        lastSyncedAt: true,
        lastError: true,
      },
    });
    if (!connection) {
      return {
        provider: 'github',
        status: 'DISCONNECTED',
        lastSyncedAt: null,
        lastError: null,
      };
    }
    return {
      provider: connection.provider,
      status: connection.status,
      lastSyncedAt: connection.lastSyncedAt?.toISOString() ?? null,
      lastError: connection.lastError,
    };
  }

  async repositories(
    user: AuthenticatedUser,
    query: GithubRepositoryQueryDto,
  ): Promise<GithubRepositoryListDto> {
    await this.products.requireProductAccess(user, query.productId, 'product.read');
    const repositories = await this.prisma.productRepository.findMany({
      where: { productId: query.productId, deletedAt: null },
      orderBy: [{ repositoryOwner: 'asc' }, { repositoryName: 'asc' }],
    });
    return { data: repositories.map(toRepository) };
  }

  async pullRequests(
    user: AuthenticatedUser,
    query: GithubPullRequestQueryDto,
  ): Promise<GithubPullRequestListDto> {
    await this.products.requireProductAccess(user, query.productId, 'product.read');
    const repository = query.repositoryId
      ? await this.prisma.productRepository.findFirst({
          where: {
            id: query.repositoryId,
            productId: query.productId,
            deletedAt: null,
          },
          select: { id: true },
        })
      : null;
    if (query.repositoryId && !repository) {
      throw new NotFoundException('GitHub repository not found');
    }
    const pullRequests = await this.prisma.githubPullRequest.findMany({
      where: {
        repository: {
          productId: query.productId,
          deletedAt: null,
        },
        ...(query.repositoryId ? { repositoryId: query.repositoryId } : {}),
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    });
    return { data: pullRequests.map(toPullRequest) };
  }

  async branches(
    user: AuthenticatedUser,
    query: GithubBranchQueryDto,
  ): Promise<GithubBranchListDto> {
    await this.products.requireProductAccess(user, query.productId, 'product.read');
    const repository = query.repositoryId
      ? await this.prisma.productRepository.findFirst({
          where: {
            id: query.repositoryId,
            productId: query.productId,
            deletedAt: null,
          },
          select: { id: true },
        })
      : null;
    if (query.repositoryId && !repository) {
      throw new NotFoundException('GitHub repository not found');
    }
    const branches = await this.prisma.githubBranch.findMany({
      where: {
        repository: {
          productId: query.productId,
          deletedAt: null,
        },
        ...(query.repositoryId ? { repositoryId: query.repositoryId } : {}),
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return { data: branches.map(toBranch) };
  }
}
