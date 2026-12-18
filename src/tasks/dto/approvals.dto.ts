import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TaskApprovalOutcome, TaskApprovalStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class CreateApprovalDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'Must be a project member with the manager role, and not the requester, the assignee or the reviewer',
  })
  @IsUUID()
  approverId: string;

  @ApiProperty({
    format: 'date-time',
    description: 'The approval deadline. Must be in the future.',
  })
  @IsISO8601({ strict: true })
  dueAt: string;
}

export class ListTaskApprovalsQueryDto {
  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 50;

  @ApiPropertyOptional({
    description: 'Opaque. Pass the next_cursor of the previous page to get the next one.',
  })
  @IsOptional()
  @IsString()
  cursor?: string;
}

export class ListApprovalsQueryDto extends ListTaskApprovalsQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  approverId?: string;

  @ApiPropertyOptional({ enum: TaskApprovalStatus })
  @IsOptional()
  @IsEnum(TaskApprovalStatus)
  status?: TaskApprovalStatus;
}

export class ApprovalDecisionDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) decidedBy: string;
  @ApiProperty({ enum: TaskApprovalOutcome }) decision: TaskApprovalOutcome;
  @ApiProperty({ type: String, nullable: true }) comment: string | null;
  @ApiProperty({ format: 'date-time' }) decidedAt: string;
}

export class DecideApprovalDto {
  @ApiProperty({ enum: TaskApprovalOutcome })
  @IsEnum(TaskApprovalOutcome)
  decision: TaskApprovalOutcome;

  @ApiPropertyOptional({
    maxLength: 5000,
    description:
      'Required for REJECTED and CHANGES_REQUESTED: a missing or blank comment is refused with 422.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(5000)
  comment?: string;
}

export class ApprovalResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) taskId: string;
  @ApiProperty({ format: 'uuid' }) requestedBy: string;
  @ApiProperty({ format: 'uuid' }) approverId: string;
  @ApiProperty({ enum: TaskApprovalStatus }) status: TaskApprovalStatus;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) dueAt:
    string | null;
  @ApiProperty({
    description:
      'True while the request is pending and its deadline has passed. Computed on read.',
  })
  overdue: boolean;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ format: 'date-time' }) updatedAt: string;
  @ApiProperty({
    type: [ApprovalDecisionDto],
    description: 'Oldest first. Decisions are never changed or deleted.',
  })
  decisions: ApprovalDecisionDto[];
}

export class ApprovalPageDto {
  @ApiProperty({ type: [ApprovalResponseDto] })
  data: ApprovalResponseDto[];

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Pass as cursor to get the next page. Null on the last page.',
  })
  next_cursor: string | null;
}
