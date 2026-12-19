import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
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
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPreconditionRequiredResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Request } from 'express';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import {
  ChangeReviewerDto,
  CreateTaskDto,
  GetTaskQueryDto,
  CreateSubtaskDto,
  ListTasksQueryDto,
  ReasonDto,
  TaskPageDto,
  TaskResponseDto,
  TransitionTaskDto,
  UpdateTaskDto,
} from './dto/tasks.dto';
import { ListTaskReviewsQueryDto } from './dto/reviews.dto';
import { TaskUpdatesService } from './task-updates.service';
import { TaskReviewerService } from './task-reviewer.service';
import { TaskTransitionsService } from './task-transitions.service';
import { TasksService } from './tasks.service';

// No @RequirePermissions here: what a user may do depends on the project, so
// the service asks ProjectAccessService.
@ApiTags('Tasks')
@ApiBearerAuth()
@Controller('tasks')
export class TasksController {
  constructor(
    private readonly tasksService: TasksService,
    private readonly transitions: TaskTransitionsService,
    private readonly updates: TaskUpdatesService,
    private readonly reviewer: TaskReviewerService,
  ) {}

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

  @Post(':id/subtasks')
  @ApiOperation({
    summary: 'Create a subtask (task.subtask.create)',
    description:
      'The subtask is in the parent’s project and list, and has the parent’s task type unless one is given. One level only: a subtask cannot have subtasks (422). A done or cancelled parent gets none (409 parent_closed, a temporary default). Giving an assignee also needs task.assign.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'Up to 100 characters. Repeating a request with the same key returns the first result.',
  })
  @ApiCreatedResponse({ type: TaskResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid input' })
  @ApiForbiddenResponse({ description: 'Not allowed in the parent’s project' })
  @ApiNotFoundResponse({ description: 'No such task' })
  @ApiConflictResponse({
    description:
      'Key already used with different details, or parent_closed (the parent is done or cancelled)',
  })
  @ApiUnprocessableEntityResponse({
    description: 'The parent is itself a subtask, or the reviewer is the assignee',
  })
  createSubtask(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateSubtaskDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.tasksService.createSubtask(req.user, id, dto, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }

  @Get(':id/subtasks')
  @ApiOperation({ summary: 'List the subtasks of a task, newest first (task.read)' })
  @ApiOkResponse({ type: TaskPageDto })
  @ApiBadRequestResponse({ description: 'Invalid limit or cursor' })
  @ApiForbiddenResponse({ description: 'Not allowed in this project' })
  @ApiNotFoundResponse({ description: 'No such task' })
  listSubtasks(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ListTaskReviewsQueryDto,
  ) {
    return this.tasksService.listSubtasks(req.user, id, query);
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

  @Patch(':id')
  @ApiOperation({
    summary: 'Update a task’s fields (task.update)',
    description:
      'Changing the assignee also needs task.assign, and moving to another list needs task.move.list. The reviewer and the status cannot be changed here: reviewerId and statusId are refused with 422.',
  })
  @ApiHeader({
    name: 'If-Match',
    required: true,
    description: 'The task version you last read, for example 3.',
  })
  @ApiOkResponse({ type: TaskResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid input, or nothing to change' })
  @ApiForbiddenResponse({ description: 'Not allowed in this project' })
  @ApiNotFoundResponse({ description: 'No such task' })
  @ApiConflictResponse({ description: 'version_conflict (stale If-Match)' })
  @ApiUnprocessableEntityResponse({
    description: 'reviewerId or statusId sent, or the reviewer is the assignee',
  })
  @ApiPreconditionRequiredResponse({ description: 'If-Match is missing' })
  update(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTaskDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.updates.update(req.user, id, dto, { ifMatch, sourceIp: req.ip });
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Soft delete a task (task.delete)',
    description:
      'Admins, managers and project admins. The task is hidden, not removed. Refused while it has an open subtask (409 open_subtasks).',
  })
  @ApiHeader({
    name: 'If-Match',
    required: true,
    description: 'The task version you last read, for example 3.',
  })
  @ApiNoContentResponse({ description: 'Deleted' })
  @ApiForbiddenResponse({ description: 'Missing task.delete in this project' })
  @ApiNotFoundResponse({ description: 'No such task' })
  @ApiConflictResponse({
    description: 'version_conflict (stale If-Match) or open_subtasks',
  })
  @ApiPreconditionRequiredResponse({ description: 'If-Match is missing' })
  remove(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.updates.remove(req.user, id, { ifMatch, sourceIp: req.ip });
  }

  @Patch(':id/reviewer')
  @ApiOperation({
    summary: 'Change the reviewer (task.reviewer.change)',
    description:
      'A reason is required. Once work has started this needs task.reviewer.change (admins, managers and project admins); before it starts, task.update is enough. The reviewer must be a project member, not a viewer, and not the assignee. The old and the new reviewer are notified.',
  })
  @ApiHeader({
    name: 'If-Match',
    required: true,
    description: 'The task version you last read, for example 3.',
  })
  @ApiOkResponse({ type: TaskResponseDto })
  @ApiBadRequestResponse({
    description:
      'Invalid input, a reviewer who is not a member or is a viewer, or no change',
  })
  @ApiForbiddenResponse({ description: 'Not allowed to change the reviewer' })
  @ApiNotFoundResponse({ description: 'No such task' })
  @ApiConflictResponse({ description: 'version_conflict (stale If-Match)' })
  @ApiUnprocessableEntityResponse({
    description: 'A reason is required, or the reviewer is the assignee',
  })
  @ApiPreconditionRequiredResponse({ description: 'If-Match is missing' })
  changeReviewer(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ChangeReviewerDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.reviewer.change(req.user, id, dto, { ifMatch, sourceIp: req.ip });
  }

  @Post(':id/transitions')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Change a task’s status (task.status.change)',
    description:
      'Only moves listed in the workflow’s transition rules are allowed. Entering a done status must pass the project’s gate rules: when approval is required, only from the approval status with the latest approval request approved (409 approval_required); when QA or review is required, the latest such review must have passed (409 qa_required, review_required).',
  })
  @ApiHeader({
    name: 'If-Match',
    required: true,
    description: 'The task version you last read, for example 3.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'Up to 100 characters. Repeating a request with the same key returns the first result.',
  })
  @ApiOkResponse({ type: TaskResponseDto })
  @ApiBadRequestResponse({
    description: 'Invalid input, or a status from another workflow',
  })
  @ApiForbiddenResponse({ description: 'Not allowed in this project' })
  @ApiNotFoundResponse({ description: 'No such task' })
  @ApiConflictResponse({
    description:
      'transition_not_allowed, approval_required, qa_required, review_required, version_conflict (stale If-Match), or an Idempotency-Key used with different details',
  })
  @ApiUnprocessableEntityResponse({ description: 'This transition needs a reason' })
  @ApiPreconditionRequiredResponse({ description: 'If-Match is missing' })
  transition(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TransitionTaskDto,
    @Headers('if-match') ifMatch?: string,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.transitions.transition(req.user, id, dto, {
      ifMatch,
      idempotencyKey,
      sourceIp: req.ip,
    });
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Cancel a task (task.cancel)',
    description:
      'A reason is required. Members may cancel only tasks they created or are assigned to; admins, managers and project admins may cancel any task in their project. A done or cancelled task cannot be cancelled.',
  })
  @ApiHeader({
    name: 'If-Match',
    required: true,
    description: 'The task version you last read, for example 3.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'Up to 100 characters. Repeating a request with the same key returns the first result.',
  })
  @ApiOkResponse({ type: TaskResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid input' })
  @ApiForbiddenResponse({
    description: 'Not allowed in this project, or a member who has no part in the task',
  })
  @ApiNotFoundResponse({ description: 'No such task' })
  @ApiConflictResponse({
    description:
      'transition_not_allowed, version_conflict (stale If-Match), or an Idempotency-Key used with different details',
  })
  @ApiUnprocessableEntityResponse({ description: 'A reason is required' })
  @ApiPreconditionRequiredResponse({ description: 'If-Match is missing' })
  cancel(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReasonDto,
    @Headers('if-match') ifMatch?: string,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.transitions.cancel(req.user, id, dto, {
      ifMatch,
      idempotencyKey,
      sourceIp: req.ip,
    });
  }

  @Post(':id/reopen')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Reopen a done or cancelled task (task.reopen)',
    description:
      'A reason is required. A done task goes back to In Progress and a cancelled task to Not Started. Members may reopen only tasks they created or are assigned to. The task’s reopen count goes up by one.',
  })
  @ApiHeader({
    name: 'If-Match',
    required: true,
    description: 'The task version you last read, for example 3.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'Up to 100 characters. Repeating a request with the same key returns the first result.',
  })
  @ApiOkResponse({ type: TaskResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid input' })
  @ApiForbiddenResponse({
    description: 'Not allowed in this project, or a member who has no part in the task',
  })
  @ApiNotFoundResponse({ description: 'No such task' })
  @ApiConflictResponse({
    description:
      'transition_not_allowed, version_conflict (stale If-Match), or an Idempotency-Key used with different details',
  })
  @ApiUnprocessableEntityResponse({ description: 'A reason is required' })
  @ApiPreconditionRequiredResponse({ description: 'If-Match is missing' })
  reopen(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReasonDto,
    @Headers('if-match') ifMatch?: string,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.transitions.reopen(req.user, id, dto, {
      ifMatch,
      idempotencyKey,
      sourceIp: req.ip,
    });
  }
}
