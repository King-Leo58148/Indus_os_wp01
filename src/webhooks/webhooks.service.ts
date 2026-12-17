import {
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { Prisma, Webhook } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { DomainEventName } from '../contracts/interfaces';
import { CreateWebhookDto, UpdateWebhookDto } from './dto/webhooks.dto';

type RedactedWebhook = Omit<Webhook, 'secret'>;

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
      data: { ...input, payload: input.payload as Prisma.InputJsonValue },
    });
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

  // Single-org deployment today — see DepartmentsService for the same note.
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
