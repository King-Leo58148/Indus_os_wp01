import { Controller, Get, Param, ParseUUIDPipe, Query, Req } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Request } from 'express';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { ListTaskHistoryQueryDto, TaskHistoryPageDto } from './dto/task-history.dto';
import { TaskHistoryService } from './task-history.service';

// No @RequirePermissions here: the permission is checked per project in the service.
@ApiTags('Tasks')
@ApiBearerAuth()
@Controller()
export class TaskHistoryController {
  constructor(private readonly history: TaskHistoryService) {}

  @Get('tasks/:id/history')
  @ApiOperation({
    summary: 'Full history of a task, newest first (activity.read.task)',
    description:
      'Every activity event of the task: updates, status changes, assignments, reviews and approvals. GET /tasks/{id}?include=recentActivity returns only the last 5.',
  })
  @ApiOkResponse({ type: TaskHistoryPageDto })
  @ApiBadRequestResponse({ description: 'Invalid limit or cursor' })
  @ApiForbiddenResponse({ description: 'Missing activity.read.task in this project' })
  @ApiNotFoundResponse({ description: 'No such task' })
  list(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ListTaskHistoryQueryDto,
  ) {
    return this.history.list(req.user, id, query);
  }
}
