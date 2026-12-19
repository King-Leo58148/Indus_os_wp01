import { ApiProperty } from '@nestjs/swagger';
import { TaskActivityDto } from './tasks.dto';

export { ListTaskReviewsQueryDto as ListTaskHistoryQueryDto } from './reviews.dto';

export class TaskHistoryPageDto {
  @ApiProperty({ type: [TaskActivityDto] })
  data: TaskActivityDto[];

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Pass as cursor to get the next page. Null on the last page.',
  })
  next_cursor: string | null;
}
