import { Module } from '@nestjs/common';
import { GithubWebhookController } from './github-webhook.controller';
import { GithubWebhookService } from './github-webhook.service';
import { WebhookDispatcherService } from './webhook-dispatcher.service';
import { WebhookRetryService } from './webhook-retry.service';
import { WebhooksController } from './webhooks.controller';
import { WebhooksService } from './webhooks.service';

@Module({
  controllers: [WebhooksController, GithubWebhookController],
  providers: [
    WebhooksService,
    WebhookDispatcherService,
    WebhookRetryService,
    GithubWebhookService,
  ],
})
export class WebhooksModule {}
