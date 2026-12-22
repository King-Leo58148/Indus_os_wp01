import { Module } from '@nestjs/common';
import { ProductsModule } from '../products/products.module';
import { GithubIntegrationController } from './github-integration.controller';
import { GithubIntegrationService } from './github-integration.service';
import { GithubWebhookController } from './github-webhook.controller';
import { GithubWebhookService } from './github-webhook.service';
import { WebhookDispatcherService } from './webhook-dispatcher.service';
import { WebhookRetryService } from './webhook-retry.service';
import { WebhooksController } from './webhooks.controller';
import { WebhooksService } from './webhooks.service';

@Module({
  imports: [ProductsModule],
  controllers: [WebhooksController, GithubWebhookController, GithubIntegrationController],
  providers: [
    WebhooksService,
    WebhookDispatcherService,
    WebhookRetryService,
    GithubWebhookService,
    GithubIntegrationService,
  ],
})
export class WebhooksModule {}
