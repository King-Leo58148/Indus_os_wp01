import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ReviewStatus, ReviewType } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ApprovalResponseDto } from './approvals.dto';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class CreateReviewDto {
  @ApiProperty({ enum: ReviewType })
  @IsEnum(ReviewType)
  reviewType: ReviewType;

  @ApiProperty({
    format: 'uuid',
    description: 'Must be a member of the project, not a viewer, and not the assignee',
  })
  @IsUUID()
  reviewerId: string;
}

export class ListTaskReviewsQueryDto {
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

export class ListReviewsQueryDto extends ListTaskReviewsQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  reviewerId?: string;

  @ApiPropertyOptional({ enum: ReviewStatus })
  @IsOptional()
  @IsEnum(ReviewStatus)
  status?: ReviewStatus;
}

export class ReviewResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) taskId: string;
  @ApiProperty({ enum: ReviewType }) reviewType: ReviewType;
  @ApiProperty({ format: 'uuid' }) reviewerId: string;
  @ApiProperty({ enum: ReviewStatus }) status: ReviewStatus;
  @ApiProperty({ type: String, nullable: true }) summary: string | null;
  @ApiProperty({ format: 'uuid' }) createdBy: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  completedAt: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  completedBy: string | null;
}

export class ReviewPageDto {
  @ApiProperty({ type: [ReviewResponseDto] })
  data: ReviewResponseDto[];

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Pass as cursor to get the next page. Null on the last page.',
  })
  next_cursor: string | null;
}

export class CompleteReviewDto {
  @ApiProperty({
    enum: [ReviewStatus.PASSED, ReviewStatus.FAILED, ReviewStatus.PASSED_WITH_NOTES],
  })
  @IsIn([ReviewStatus.PASSED, ReviewStatus.FAILED, ReviewStatus.PASSED_WITH_NOTES])
  status: ReviewStatus;

  @ApiProperty({ minLength: 1, maxLength: 5000 })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(5000)
  summary: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Hand-off: with a passing outcome and approvalDueAt, asks this manager for final approval and moves the task to Awaiting Approval. The task must be in review or QA, and pass the QA and review gates (409 qa_required, review_required).',
  })
  @IsOptional()
  @IsUUID()
  approverId?: string;

  @ApiPropertyOptional({
    format: 'date-time',
    description: 'The approval deadline, set by the reviewer. Needed with approverId.',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  approvalDueAt?: string;
}

export class CompleteReviewResultDto extends ReviewResponseDto {
  @ApiProperty({
    type: ApprovalResponseDto,
    nullable: true,
    description: 'The approval request made by the hand-off, if there was one',
  })
  approval: ApprovalResponseDto | null;
}

export class CancelReviewDto {
  @ApiPropertyOptional({
    maxLength: 1000,
    description: 'Required. A missing or blank reason is refused with 422.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

export class CreateReviewCommentDto {
  @ApiProperty({ minLength: 1, maxLength: 5000 })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(5000)
  body: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'A comment on the same review that this one replies to',
  })
  @IsOptional()
  @IsUUID()
  parentId?: string;
}

export class ReviewCommentResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) reviewId: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) parentId: string | null;
  @ApiProperty({ format: 'uuid' }) authorId: string;
  @ApiProperty() body: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
}

export class ReviewCommentPageDto {
  @ApiProperty({ type: [ReviewCommentResponseDto] })
  data: ReviewCommentResponseDto[];

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Pass as cursor to get the next page. Null on the last page.',
  })
  next_cursor: string | null;
}
