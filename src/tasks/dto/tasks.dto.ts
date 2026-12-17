import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { StatusCategory, TaskPriority } from '@prisma/client';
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
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class CreateTaskDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  projectId: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  listId: string;

  @ApiProperty({ maxLength: 200 })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  taskTypeId: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Needs task.assign' })
  @IsOptional()
  @IsUUID()
  assigneeId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Must differ from the assignee' })
  @IsOptional()
  @IsUUID()
  reviewerId?: string;

  @ApiPropertyOptional({ enum: TaskPriority, default: TaskPriority.NONE })
  @IsOptional()
  @IsEnum(TaskPriority)
  priority?: TaskPriority;

  @ApiPropertyOptional({ format: 'date', example: '2026-03-15' })
  @IsOptional()
  @Matches(DATE_ONLY, { message: 'startDate must be a date as YYYY-MM-DD' })
  @IsISO8601({ strict: true })
  startDate?: string;

  @ApiPropertyOptional({ format: 'date', example: '2026-03-15' })
  @IsOptional()
  @Matches(DATE_ONLY, { message: 'dueDate must be a date as YYYY-MM-DD' })
  @IsISO8601({ strict: true })
  dueDate?: string;
}

export class GetTaskQueryDto {
  @ApiPropertyOptional({
    enum: ['recentActivity'],
    description: 'Add the last 5 activity events',
  })
  @IsOptional()
  @IsIn(['recentActivity'])
  include?: 'recentActivity';
}

export class ListTasksQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  projectId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  listId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  assigneeId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  reviewerId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  statusId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  taskTypeId?: string;

  @ApiPropertyOptional({
    format: 'date',
    example: '2026-03-15',
    description: 'Tasks due on or before this day',
  })
  @IsOptional()
  @Matches(DATE_ONLY, { message: 'dueBefore must be a date as YYYY-MM-DD' })
  @IsISO8601({ strict: true })
  dueBefore?: string;

  @ApiPropertyOptional({
    maxLength: 200,
    description: 'Case-insensitive match on the title or description',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  q?: string;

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
  @IsNotEmpty()
  @MaxLength(200)
  cursor?: string;
}

export class TransitionTaskDto {
  @ApiProperty({ format: 'uuid', description: 'The status to move the task to' })
  @IsUUID()
  statusId: string;

  @ApiPropertyOptional({
    maxLength: 1000,
    description: 'Required for some transitions (for example sending work back)',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

export class ReasonDto {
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

export class TaskStatusDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ enum: StatusCategory })
  category: StatusCategory;
}

export class TaskActivityDto {
  @ApiProperty()
  id: number;

  @ApiProperty({ example: 'task.created' })
  eventType: string;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  actorId: string | null;

  @ApiProperty({ nullable: true, type: Object })
  before: unknown;

  @ApiProperty({ nullable: true, type: Object })
  after: unknown;

  @ApiProperty({ nullable: true, type: Object })
  metadata: unknown;

  @ApiProperty({ format: 'date-time' })
  createdAt: string;
}

export class TaskResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  projectId: string;

  @ApiProperty({ format: 'uuid' })
  listId: string;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  parentTaskId: string | null;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  taskTypeId: string | null;

  @ApiProperty()
  title: string;

  @ApiProperty({ nullable: true, type: String })
  description: string | null;

  @ApiProperty({ type: TaskStatusDto })
  status: TaskStatusDto;

  @ApiProperty({ enum: TaskPriority })
  priority: TaskPriority;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  assigneeId: string | null;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  reviewerId: string | null;

  @ApiProperty({ format: 'uuid' })
  createdBy: string;

  @ApiProperty({ format: 'date', nullable: true, type: String })
  startDate: string | null;

  @ApiProperty({ format: 'date', nullable: true, type: String })
  dueDate: string | null;

  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  completedAt: string | null;

  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  cancelledAt: string | null;

  @ApiProperty({ nullable: true, type: String })
  cancelReason: string | null;

  @ApiProperty({ description: 'How many times the task has been reopened' })
  reopenCount: number;

  @ApiProperty()
  version: number;

  @ApiProperty({ format: 'date-time' })
  createdAt: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt: string;

  @ApiPropertyOptional({ type: [TaskActivityDto] })
  recentActivity?: TaskActivityDto[];
}

export class TaskPageDto {
  @ApiProperty({ type: [TaskResponseDto] })
  data: TaskResponseDto[];

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Pass as cursor to get the next page. Null on the last page.',
  })
  next_cursor: string | null;
}
