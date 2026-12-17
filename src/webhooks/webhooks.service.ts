import {
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { Prisma, Webhook, WebhookDelivery } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { DomainEventName } from '../contracts/interfaces';
import { CreateWebhookDto, UpdateWebhookDto } from './dto/webhooks.dto';
import { WebhookDeliveryOutcome } from './webhook-delivery.util';

type RedactedWebhook = Omit<Webhook, 'secret'>;
export type WebhookDeliveryWithWebhook = WebhookDelivery & { webhook: Webhook };

/** Delay before each retry, indexed by (attempt - 1): 1m, 5m, 30m, 2h.
 * After the 4th retry (5 attempts total) a delivery is left failed with no
 * further nextRetryAt — a dead letter, visible via GET /webhooks/:id/deliveries. */
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000];

@Injectable()
export class WebhooksService {
  constructor(private readonly prisma: PrismaService) {}

  /** Returns the secret once, on creation only — never again afterwards. */
  async create(dto: CreateWebhookDto): Promise<Webhook> {
    const orgId = await this.resolveOrgId();
    const secret = randomBytes(32).toString('hex');
    return this.prisma.webhook.create({
      data: { orgId, url: dto.url, events: dto.events, secret },
    });
  }

  async findAll(): Promise<RedactedWebhook[]> {
    const webhooks = await this.prisma.webhook.findMany({
      where: { deletedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    return webhooks.map((webhook) => this.redact(webhook));
  }

  async update(id: string, dto: UpdateWebhookDto): Promise<RedactedWebhook> {
    await this.findActiveOrThrow(id);
    const updated = await this.prisma.webhook.update({
      where: { id },
      data: { url: dto.url, events: dto.events, active: dto.active },
    });
    return this.redact(updated);
  }

  async remove(id: string): Promise<void> {
    await this.findActiveOrThrow(id);
    await this.prisma.webhook.update({
      where: { id },
      data: { deletedAt: new Date(), active: false },
    });
  }

  /** Full rows, secret included — delivery is the only internal caller. */
  async findActiveSubscribers(eventName: DomainEventName): Promise<Webhook[]> {
    return this.prisma.webhook.findMany({
      where: { deletedAt: null, active: true, events: { has: eventName } },
    });
  }

  async recordDelivery(input: {
    webhookId: string;
    eventType: string;
    payload: Record<string, unknown>;
    statusCode: number | null;
    response: string | null;
    success: boolean;
  }): Promise<void> {
    await this.prisma.webhookDelivery.create({
      data: {
        ...input,
        payload: input.payload as Prisma.InputJsonValue,
        attempt: 1,
        nextRetryAt: input.success ? null : this.computeNextRetryAt(1),
      },
    });
  }

  /** Failed deliveries whose next retry is due. Retry is handled by
   * WebhookRetryService, which resends the already-stored payload. */
  async findDueRetries(now: Date): Promise<WebhookDeliveryWithWebhook[]> {
    return this.prisma.webhookDelivery.findMany({
      where: { success: false, nextRetryAt: { lte: now } },
      include: { webhook: true },
    });
  }

  async recordRetryResult(
    deliveryId: string,
    previousAttempt: number,
    outcome: WebhookDeliveryOutcome,
  ): Promise<void> {
    const attempt = previousAttempt + 1;
    await this.prisma.webhookDelivery.update({
      where: { id: deliveryId },
      data: {
        ...outcome,
        attempt,
        attemptedAt: new Date(),
        nextRetryAt: outcome.success ? null : this.computeNextRetryAt(attempt),
      },
    });
  }

  /** Up to the 50 most recent delivery attempts for a webhook, newest first. */
  async findDeliveries(webhookId: string): Promise<WebhookDelivery[]> {
    const webhook = await this.prisma.webhook.findUnique({ where: { id: webhookId } });
    if (!webhook) {
      throw new NotFoundException('Webhook not found');
    }
    return this.prisma.webhookDelivery.findMany({
      where: { webhookId },
      orderBy: { attemptedAt: 'desc' },
      take: 50,
    });
  }

  private computeNextRetryAt(attempt: number): Date | null {
    const delay = RETRY_DELAYS_MS[attempt - 1];
    return delay === undefined ? null : new Date(Date.now() + delay);
  }

  private redact(webhook: Webhook): RedactedWebhook {
    return {
      id: webhook.id,
      orgId: webhook.orgId,
      url: webhook.url,
      events: webhook.events,
      active: webhook.active,
      createdAt: webhook.createdAt,
      deletedAt: webhook.deletedAt,
    };
  }

  private async findActiveOrThrow(id: string): Promise<Webhook> {
    const webhook = await this.prisma.webhook.findFirst({
      where: { id, deletedAt: null },
    });
    if (!webhook) {
      throw new NotFoundException('Webhook not found');
    }
    return webhook;
  }

  // Single-org deployment today — revisit if/when multi-org is needed.
  private async resolveOrgId(): Promise<string> {
    const organization = await this.prisma.organization.findFirst({
      orderBy: { createdAt: 'asc' },
    });
    if (!organization) {
      throw new InternalServerErrorException(
        'No organization configured — run prisma/seed-tasks.ts before using this endpoint',
      );
    }
    return organization.id;
  }
}
