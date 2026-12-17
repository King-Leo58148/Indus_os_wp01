import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { createHmac, randomUUID } from 'node:crypto';
import { Webhook } from '@prisma/client';
import { DomainEvent, DomainEventName } from '../contracts/interfaces';
import { EventBusService } from '../events/event-bus.service';
import { WEBHOOK_EVENT_NAMES } from './dto/webhooks.dto';
import { WebhooksService } from './webhooks.service';

const DELIVERY_TIMEOUT_MS = 5_000;

/**
 * Subscribes to every DomainEventName and delivers a signed HMAC POST to
 * each active webhook registered for that event. Single attempt, no retry
 * queue — see handoffs/PERMISSIONS_MATRIX_V2_UPDATE.md for that scope cut
 * (BackgroundJob already exists in the schema and would be the natural place
 * for retry, if/when that's asked for).
 */
@Injectable()
export class WebhookDispatcherService implements OnModuleInit {
  private readonly logger = new Logger(WebhookDispatcherService.name);

  constructor(
    private readonly eventBus: EventBusService,
    private readonly webhooksService: WebhooksService,
  ) {}

  onModuleInit(): void {
    for (const eventName of WEBHOOK_EVENT_NAMES) {
      this.eventBus.subscribe(eventName, (event) => this.handle(eventName, event));
    }
  }

  private async handle(eventName: DomainEventName, event: DomainEvent): Promise<void> {
    const webhooks = await this.webhooksService.findActiveSubscribers(eventName);
    await Promise.allSettled(
      webhooks.map((webhook) => this.deliver(webhook, eventName, event)),
    );
  }

  private async deliver(
    webhook: Webhook,
    eventName: DomainEventName,
    event: DomainEvent,
  ): Promise<void> {
    const payload = {
      id: event.idempotencyKey,
      type: eventName,
      occurred_at: event.timestamp,
      data: {
        recordId: event.recordId,
        actorId: event.actorId,
        correlationId: event.correlationId,
        ...event.payload,
      },
    };
    const body = JSON.stringify(payload);
    const signature = createHmac('sha256', webhook.secret).update(body).digest('hex');

    let statusCode: number | null = null;
    let response: string | null = null;
    let success = false;
    try {
      const res = await fetch(webhook.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Indus-Signature': `sha256=${signature}`,
          'X-Indus-Event': eventName,
          'X-Indus-Delivery': randomUUID(),
        },
        body,
        signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      });
      statusCode = res.status;
      response = (await res.text().catch(() => '')).slice(0, 2000);
      success = res.ok;
    } catch (err) {
      response =
        err instanceof Error ? err.message.slice(0, 2000) : 'Unknown delivery error';
      this.logger.warn(
        `Webhook delivery failed for ${webhook.id} (${eventName}): ${response}`,
      );
    }

    await this.webhooksService.recordDelivery({
      webhookId: webhook.id,
      eventType: eventName,
      payload,
      statusCode,
      response,
      success,
    });
  }
}
