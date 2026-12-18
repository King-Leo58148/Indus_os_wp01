import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { TaskResponseDto } from './tasks.dto';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** How an assignment change was made. */
export const ASSIGNMENT_VIA = ['create', 'update', 'assignment'] as const;
export type AssignmentVia = (typeof ASSIGNMENT_VIA)[number];

export class AssignTaskDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'The new assignee: a member of the project, not a viewer, not the reviewer',
  })
  @IsUUID()
  assigneeId: string;

  @ApiProperty({
    maxLength: 1000,
    description: 'Why. Required: a missing or blank reason gives 422.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

export class TaskAssignmentDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) taskId: string;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  previousAssigneeId: string | null;

  @ApiProperty({
    format: 'uuid',
    nullable: true,
    type: String,
    description: 'Null when the task was unassigned (through PATCH)',
  })
  assigneeId: string | null;

  @ApiProperty({ format: 'uuid' }) assignedBy: string;

  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Null for changes made through task create or PATCH',
  })
  reason: string | null;

  @ApiProperty({ enum: ASSIGNMENT_VIA }) via: AssignmentVia;
  @ApiProperty({ format: 'date-time' }) assignedAt: string;
}

export class AssignTaskResultDto extends TaskAssignmentDto {
  @ApiProperty({ type: TaskResponseDto, description: 'The task after the change' })
  task: TaskResponseDto;
}

export class TaskAssignmentPageDto {
  @ApiProperty({ type: [TaskAssignmentDto] })
  data: TaskAssignmentDto[];

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Pass as cursor to get the next page. Null on the last page.',
  })
  next_cursor: string | null;
}

export { ListTaskReviewsQueryDto as ListTaskAssignmentsQueryDto } from './reviews.dto';
