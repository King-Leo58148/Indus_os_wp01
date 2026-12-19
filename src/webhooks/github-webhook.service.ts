import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { IAuditWriter, IEventBus } from '../contracts/interfaces';
import { verifyGithubSignature } from './github-webhook-signature.util';

@Injectable()
export class GithubWebhookService {
  private readonly logger = new Logger(GithubWebhookService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
    @Inject(CONTRACTS_TOKENS.EVENT_BUS)
    private readonly eventBus: IEventBus,
  ) {}

  /** Verifies, deduplicates and maps a GitHub delivery to registered repositories. */
  async handleDelivery(
    rawBody: Buffer | undefined,
    signatureHeader: string | undefined,
    eventType: string | undefined,
    deliveryId: string | undefined,
  ): Promise<{ received: true }> {
    const secret = this.config.get<string>('GITHUB_WEBHOOK_SECRET');
    if (!secret) {
      throw new ServiceUnavailableException('GitHub webhook ingestion is not configured');
    }

    if (!rawBody || !verifyGithubSignature(rawBody, secret, signatureHeader)) {
      throw new UnauthorizedException('Invalid webhook signature');
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
    } catch {
      throw new BadRequestException('GitHub webhook payload must be valid JSON');
    }
    const repository = this.repositoryIdentity(payload);
    const normalizedEventType = eventType ?? 'unknown';
    if (!deliveryId) {
      throw new BadRequestException('X-GitHub-Delivery is required');
    }
    const normalizedDeliveryId = deliveryId;
    let duplicate = false;
    let connectionId = '';
    let emittedTaskId: string | null = null;
    let emittedOrgId = '';
    let pullRequestNumber: number | null = null;
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const delivery = await tx.githubWebhookDelivery.create({
          data: {
            deliveryId: normalizedDeliveryId,
            eventType: normalizedEventType,
            repositoryOwner: repository.owner,
            repositoryName: repository.name,
            payload: payload as Prisma.InputJsonObject,
          },
        });
        const connection = await tx.integrationConnection.upsert({
          where: { provider: 'github' },
          create: {
            provider: 'github',
            status: 'CONNECTED',
            lastSyncedAt: new Date(),
          },
          update: {
            status: 'CONNECTED',
            lastSyncedAt: new Date(),
            lastError: null,
          },
        });
        const repositories = await tx.productRepository.findMany({
          where: {
            repositoryOwner: {
              equals: repository.owner,
              mode: 'insensitive',
            },
            repositoryName: {
              equals: repository.name,
              mode: 'insensitive',
            },
            deletedAt: null,
          },
          select: { id: true, product: { select: { orgId: true } } },
        });
        if (normalizedEventType === 'pull_request') {
          const pullRequest = this.pullRequestPayload(payload);
          const taskId = await this.resolveTaskId(tx, pullRequest.taskText);
          for (const registered of repositories) {
            await tx.githubPullRequest.upsert({
              where: {
                repositoryId_externalId: {
                  repositoryId: registered.id,
                  externalId: String(pullRequest.externalId),
                },
              },
              create: {
                repositoryId: registered.id,
                externalId: String(pullRequest.externalId),
                number: pullRequest.number,
                title: pullRequest.title,
                state: pullRequest.state,
                headSha: pullRequest.headSha,
                baseBranch: pullRequest.baseBranch,
                taskId,
                payload: payload as Prisma.InputJsonObject,
              },
              update: {
                number: pullRequest.number,
                title: pullRequest.title,
                state: pullRequest.state,
                headSha: pullRequest.headSha,
                baseBranch: pullRequest.baseBranch,
                taskId,
                payload: payload as Prisma.InputJsonObject,
              },
            });
            await tx.productRepository.update({
              where: { id: registered.id },
              data: {
                integrationStatus: 'SYNCED',
                lastSyncedAt: new Date(),
              },
            });
          }
          if (repositories.length > 0) {
            emittedTaskId = taskId;
            pullRequestNumber = pullRequest.number;
            emittedOrgId = repositories[0].product.orgId;
          }
        } else if (normalizedEventType === 'push') {
          const commits = this.commitPayloads(payload);
          const branch = this.branchPayload(payload);
          for (const registered of repositories) {
            const branchTaskId = await this.resolveTaskId(tx, branch.name);
            await tx.githubBranch.upsert({
              where: {
                repositoryId_name: {
                  repositoryId: registered.id,
                  name: branch.name,
                },
              },
              create: {
                repositoryId: registered.id,
                name: branch.name,
                headSha: branch.headSha,
                taskId: branchTaskId,
                payload: branch.payload as Prisma.InputJsonObject,
              },
              update: {
                headSha: branch.headSha,
                taskId: branchTaskId,
                payload: branch.payload as Prisma.InputJsonObject,
              },
            });
            for (const commit of commits) {
              const taskId = await this.resolveTaskId(tx, commit.message);
              await tx.githubCommit.upsert({
                where: {
                  repositoryId_sha: {
                    repositoryId: registered.id,
                    sha: commit.sha,
                  },
                },
                create: {
                  repositoryId: registered.id,
                  sha: commit.sha,
                  message: commit.message,
                  taskId,
                  payload: commit.payload as Prisma.InputJsonObject,
                },
                update: {
                  message: commit.message,
                  taskId,
                  payload: commit.payload as Prisma.InputJsonObject,
                },
              });
            }
            await tx.productRepository.update({
              where: { id: registered.id },
              data: {
                integrationStatus: 'SYNCED',
                lastSyncedAt: new Date(),
              },
            });
          }
        }
        return { connectionId: connection.id, deliveryId: delivery.id };
      });
      connectionId = result.connectionId;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        duplicate = true;
      } else {
        throw error;
      }
    }

    if (duplicate) return { received: true };

    try {
      await this.auditWriter.write({
        actorId: null,
        actionType: 'GITHUB_WEBHOOK_RECEIVED',
        affectedEntity: 'integration_connections',
        affectedRecordId: connectionId,
        newValue: {
          eventType: normalizedEventType,
          deliveryId: normalizedDeliveryId,
          repository: `${repository.owner}/${repository.name}`,
        },
        result: 'SUCCESS',
        correlationId: normalizedDeliveryId,
      });
    } catch (err) {
      this.logger.error(
        `Failed to audit a GitHub webhook delivery: ${(err as Error).message}`,
      );
    }

    if (emittedTaskId && emittedOrgId && pullRequestNumber !== null) {
      await this.eventBus.emit({
        eventName: 'github.pull_request.updated',
        recordId: String(pullRequestNumber),
        actorId: `github:${this.githubActor(payload)}`,
        timestamp: new Date().toISOString(),
        correlationId: normalizedDeliveryId,
        idempotencyKey: normalizedDeliveryId,
        orgId: emittedOrgId,
        schemaVersion: '1',
        payload: {
          taskId: emittedTaskId,
          repository: `${repository.owner}/${repository.name}`,
          pullRequestNumber,
          headSha: this.pullRequestPayload(payload).headSha,
          state: this.pullRequestPayload(payload).state,
        },
      });
    }

    return { received: true };
  }

  private repositoryIdentity(payload: Record<string, unknown>): {
    owner: string;
    name: string;
  } {
    const repository = payload.repository as Record<string, unknown> | undefined;
    const fullName = repository?.full_name;
    if (typeof fullName !== 'string') {
      throw new BadRequestException('GitHub repository.full_name is required');
    }
    const parts = fullName.split('/');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new BadRequestException('GitHub repository.full_name is invalid');
    }
    return { owner: parts[0], name: parts[1] };
  }

  private pullRequestPayload(payload: Record<string, unknown>): {
    externalId: number;
    number: number;
    title: string;
    state: string;
    headSha: string;
    baseBranch: string;
    taskText: string;
  } {
    const pullRequest = payload.pull_request as Record<string, unknown> | undefined;
    const head = pullRequest?.head as Record<string, unknown> | undefined;
    const base = pullRequest?.base as Record<string, unknown> | undefined;
    const externalId = pullRequest?.id;
    const number = pullRequest?.number;
    const title = pullRequest?.title;
    const state = pullRequest?.state;
    const headSha = head?.sha;
    const baseBranch = base?.ref;
    if (
      typeof externalId !== 'number' ||
      typeof number !== 'number' ||
      typeof title !== 'string' ||
      typeof state !== 'string' ||
      typeof headSha !== 'string' ||
      typeof baseBranch !== 'string'
    ) {
      throw new BadRequestException('GitHub pull_request payload is incomplete');
    }
    return {
      externalId,
      number,
      title,
      state,
      headSha,
      baseBranch,
      taskText: `${pullRequest?.body ?? ''}\n${head?.ref ?? ''}`,
    };
  }

  private commitPayloads(payload: Record<string, unknown>): Array<{
    sha: string;
    message: string;
    payload: Record<string, unknown>;
  }> {
    const commits = payload.commits;
    if (!Array.isArray(commits)) {
      throw new BadRequestException('GitHub push payload commits is required');
    }

    return commits.map((commit) => {
      const value = commit as Record<string, unknown>;
      if (typeof value.id !== 'string' || typeof value.message !== 'string') {
        throw new BadRequestException('GitHub commit payload is incomplete');
      }
      return {
        sha: value.id,
        message: value.message,
        payload: value,
      };
    });
  }

  private branchPayload(payload: Record<string, unknown>): {
    name: string;
    headSha: string;
    payload: Record<string, unknown>;
  } {
    const ref = payload.ref;
    const headSha = payload.after;
    if (
      typeof ref !== 'string' ||
      !ref.startsWith('refs/heads/') ||
      typeof headSha !== 'string'
    ) {
      throw new BadRequestException('GitHub push branch payload is incomplete');
    }
    return {
      name: ref.slice('refs/heads/'.length),
      headSha,
      payload: { ref, after: headSha },
    };
  }

  private async resolveTaskId(
    tx: Prisma.TransactionClient,
    text: string,
  ): Promise<string | null> {
    const match = text.match(
      /\b(?:task_id|taskId)\s*[:=]\s*([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\b/i,
    );
    if (!match) return null;
    const task = await tx.task.findFirst({
      where: { id: match[1], deletedAt: null },
      select: { id: true },
    });
    return task?.id ?? null;
  }

  private githubActor(payload: Record<string, unknown>): string {
    const sender = payload.sender as Record<string, unknown> | undefined;
    const login = sender?.login;
    return typeof login === 'string' ? login : 'unknown';
  }
}
