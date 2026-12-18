import {
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { IAuditWriter } from '../contracts/interfaces';
import { verifyGithubSignature } from './github-webhook-signature.util';

@Injectable()
export class GithubWebhookService {
  private readonly logger = new Logger(GithubWebhookService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
  ) {}

  /** Verifies the delivery and records that the GitHub integration is alive.
   * Acknowledge-only for now: no PR \<-\> task link exists yet, so there is no
   * recipient to notify and nothing to emit on the event bus (see FR webhook
   * ingestion decision — deliberately scoped to close the ingestion gap, not
   * the notification gap). */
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

    const connection = await this.prisma.integrationConnection.upsert({
      where: { provider: 'github' },
      create: { provider: 'github', status: 'CONNECTED', lastSyncedAt: new Date() },
      update: { status: 'CONNECTED', lastSyncedAt: new Date(), lastError: null },
    });

    try {
      await this.auditWriter.write({
        actorId: null,
        actionType: 'GITHUB_WEBHOOK_RECEIVED',
        affectedEntity: 'integration_connections',
        affectedRecordId: connection.id,
        newValue: { eventType: eventType ?? null },
        result: 'SUCCESS',
        correlationId: deliveryId,
      });
    } catch (err) {
      this.logger.error(
        `Failed to audit a GitHub webhook delivery: ${(err as Error).message}`,
      );
    }

    return { received: true };
  }
}
