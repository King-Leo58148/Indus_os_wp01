import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Request } from 'express';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import {
  CreateTaskDto,
  GetTaskQueryDto,
  ListTasksQueryDto,
  TaskPageDto,
  TaskResponseDto,
} from './dto/tasks.dto';
import { TasksService } from './tasks.service';

// No @RequirePermissions here: what a user may do depends on the project, so
// the service asks ProjectAccessService.
@ApiTags('Tasks')
@ApiBearerAuth()
@Controller('tasks')
export class TasksController {
  constructor(private readonly tasksService: TasksService) {}

  @Post()
  @ApiOperation({ summary: 'Create a task (task.create)' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'Up to 100 characters. Repeating a request with the same key returns the first result.',
  })
  @ApiCreatedResponse({ type: TaskResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid input' })
  @ApiForbiddenResponse({ description: 'Not allowed in this project' })
  @ApiConflictResponse({ description: 'Key already used with different details' })
  @ApiUnprocessableEntityResponse({ description: 'Reviewer is the assignee' })
  create(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() dto: CreateTaskDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.tasksService.create(req.user, dto, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }

  @Get()
  @ApiOperation({
    summary: 'List tasks (task.read)',
    description:
      'Only tasks in projects the caller belongs to; admins see all. A project the caller cannot see gives an empty list.',
  })
  @ApiOkResponse({ type: TaskPageDto })
  @ApiBadRequestResponse({ description: 'Invalid filter or paging' })
  list(
    @Req() req: Request & { user: AuthenticatedUser },
    @Query() query: ListTasksQueryDto,
  ) {
    return this.tasksService.list(req.user, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a task (task.read)' })
  @ApiOkResponse({ type: TaskResponseDto })
  @ApiForbiddenResponse({ description: 'Not allowed in this project' })
  @ApiNotFoundResponse({ description: 'No such task' })
  findOne(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: GetTaskQueryDto,
  ) {
    return this.tasksService.findOne(req.user, id, query.include === 'recentActivity');
  }
}
