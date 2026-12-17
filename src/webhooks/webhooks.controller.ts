import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermissions } from '../rbac/decorators';
import { CreateWebhookDto, UpdateWebhookDto } from './dto/webhooks.dto';
import { WebhooksService } from './webhooks.service';

@ApiTags('Webhooks')
@ApiBearerAuth()
@Controller('webhooks')
export class WebhooksController {
  constructor(private readonly webhooksService: WebhooksService) {}

  @Get()
  @RequirePermissions('webhook.read')
  @ApiOperation({ summary: 'List webhooks (secret never returned here)' })
  findAll() {
    return this.webhooksService.findAll();
  }

  @Post()
  @RequirePermissions('webhook.create')
  @ApiOperation({ summary: 'Register a webhook — the response includes the secret once' })
  create(@Body() dto: CreateWebhookDto) {
    return this.webhooksService.create(dto);
  }

  @Patch(':id')
  @RequirePermissions('webhook.update')
  @ApiOperation({ summary: 'Update a webhook (url, subscribed events, active flag)' })
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateWebhookDto) {
    return this.webhooksService.update(id, dto);
  }

  @Delete(':id')
  @RequirePermissions('webhook.delete')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a webhook' })
  async remove(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.webhooksService.remove(id);
  }

  @Get(':id/deliveries')
  @RequirePermissions('webhook.delivery.read')
  @ApiOperation({
    summary: 'List recent delivery attempts for a webhook (newest first, up to 50)',
  })
  findDeliveries(@Param('id', ParseUUIDPipe) id: string) {
    return this.webhooksService.findDeliveries(id);
  }
}
