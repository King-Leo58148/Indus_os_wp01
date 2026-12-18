import {
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  RawBodyRequest,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { Public } from '../rbac/decorators';
import { GithubWebhookService } from './github-webhook.service';

@ApiTags('Webhooks')
@Controller('webhooks/github')
export class GithubWebhookController {
  constructor(private readonly githubWebhook: GithubWebhookService) {}

  @Public()
  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Receive a GitHub webhook delivery, verified via X-Hub-Signature-256',
  })
  @ApiResponse({
    status: 200,
    description: 'Signature verified and delivery acknowledged',
  })
  @ApiResponse({ status: 401, description: 'Missing or invalid signature' })
  @ApiResponse({ status: 503, description: 'GITHUB_WEBHOOK_SECRET is not configured' })
  handleDelivery(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-hub-signature-256') signature?: string,
    @Headers('x-github-event') eventType?: string,
    @Headers('x-github-delivery') deliveryId?: string,
  ) {
    return this.githubWebhook.handleDelivery(
      req.rawBody,
      signature,
      eventType,
      deliveryId,
    );
  }
}
