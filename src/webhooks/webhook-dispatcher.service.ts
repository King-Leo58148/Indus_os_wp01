import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Webhook } from '@prisma/client';
import { DomainEvent, DomainEventName } from '../contracts/interfaces';
import { EventBusService } from '../events/event-bus.service';
import { WEBHOOK_EVENT_NAMES } from './dto/webhooks.dto';
import { sendWebhookRequest } from './webhook-delivery.util';
import { WebhooksService } from './webhooks.service';

/**
 * Subscribes to every DomainEventName and delivers a signed HMAC POST to
 * each active webhook registered for that event. A failed first attempt is
 * picked up and retried by WebhookRetryService (see that file for the
 * backoff schedule).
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
    const { statusCode, response, success } = await sendWebhookRequest(
      webhook,
      eventName,
      payload,
    );
    if (!success) {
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
