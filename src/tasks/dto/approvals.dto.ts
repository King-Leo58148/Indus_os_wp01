import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TaskApprovalStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
} from 'class-validator';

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
