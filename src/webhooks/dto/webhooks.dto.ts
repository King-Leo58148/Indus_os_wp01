import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsUrl,
} from 'class-validator';
import { DomainEventName } from '../../contracts/interfaces';

// Mirrors contracts/interfaces.ts DomainEventName — that union is frozen, so
// keep this list in sync by hand if it ever changes.
export const WEBHOOK_EVENT_NAMES: DomainEventName[] = [
  'task.assigned',
  'task.submitted',
  'task.reviewed',
  'task.qa_requested',
  'qa.completed',
  'task.completed',
  'task.reopened',
  'task.cancelled',
  'document.approved',
  'github.pull_request.updated',
  'approval.requested',
  'approval.decided',
];

const urlOptions = { require_protocol: true, protocols: ['https', 'http'] };

export class CreateWebhookDto {
  @IsUrl(urlOptions)
  url: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsIn(WEBHOOK_EVENT_NAMES, { each: true })
  events: DomainEventName[];
}

export class UpdateWebhookDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl(urlOptions)
  url?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsIn(WEBHOOK_EVENT_NAMES, { each: true })
  events?: DomainEventName[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}
