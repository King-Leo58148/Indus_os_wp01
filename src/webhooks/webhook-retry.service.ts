import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { sendWebhookRequest } from './webhook-delivery.util';
import { WebhookDeliveryWithWebhook, WebhooksService } from './webhooks.service';

const SWEEP_INTERVAL_MS = 30_000;

/** Periodically resends failed webhook deliveries whose next retry is due.
 * See webhooks.service.ts RETRY_DELAYS_MS for the backoff schedule. */
@Injectable()
export class WebhookRetryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WebhookRetryService.name);
  private timer?: NodeJS.Timeout;

  constructor(private readonly webhooksService: WebhooksService) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      this.sweep().catch((err) => this.logger.error(`Retry sweep failed: ${err}`));
    }, SWEEP_INTERVAL_MS);
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
    }
  }

  async sweep(): Promise<void> {
    const due = await this.webhooksService.findDueRetries(new Date());
    await Promise.allSettled(due.map((delivery) => this.retryOne(delivery)));
  }

  private async retryOne(delivery: WebhookDeliveryWithWebhook): Promise<void> {
    const outcome = await sendWebhookRequest(
      delivery.webhook,
      delivery.eventType,
      delivery.payload as Record<string, unknown>,
    );
    if (!outcome.success) {
      this.logger.warn(
        `Webhook retry (attempt ${delivery.attempt + 1}) failed for ${delivery.webhookId}: ${outcome.response}`,
      );
    }
    await this.webhooksService.recordRetryResult(delivery.id, delivery.attempt, outcome);
  }
}
