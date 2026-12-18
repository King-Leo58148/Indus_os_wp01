import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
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
  ApiPreconditionRequiredResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Request } from 'express';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import {
  AssignTaskDto,
  AssignTaskResultDto,
  ListTaskAssignmentsQueryDto,
  TaskAssignmentPageDto,
} from './dto/assignments.dto';
import { TaskAssignmentsService } from './task-assignments.service';

// No @RequirePermissions here: what a user may do depends on the project, so
// the service asks ProjectAccessService.
@ApiTags('Tasks')
@ApiBearerAuth()
@Controller()
export class TaskAssignmentsController {
  constructor(private readonly assignments: TaskAssignmentsService) {}

  @Post('tasks/:id/assignments')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Assign or reassign a task, with a reason (task.assign)',
    description:
      'Records who assigned whom, replacing whom, why and when (the lead’s PDF, D2-04). The assignee must be a project member, not a viewer and not the reviewer. PATCH /tasks/{id} with assigneeId still works and is recorded too, without a reason.',
  })
  @ApiHeader({
    name: 'If-Match',
    required: true,
    description: 'The task version you last read, for example 3.',
  })
  @ApiCreatedResponse({ type: AssignTaskResultDto })
  @ApiBadRequestResponse({
    description: 'Invalid input; not a member, a viewer, or already the assignee',
  })
  @ApiForbiddenResponse({ description: 'Missing task.assign in this project' })
  @ApiNotFoundResponse({ description: 'No such task' })
  @ApiConflictResponse({ description: 'version_conflict (stale If-Match)' })
  @ApiUnprocessableEntityResponse({
    description: 'A reason is required, or the assignee is the reviewer',
  })
  @ApiPreconditionRequiredResponse({ description: 'If-Match is missing' })
  assign(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignTaskDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.assignments.assign(req.user, id, dto, { ifMatch, sourceIp: req.ip });
  }

  @Get('tasks/:id/assignments')
  @ApiOperation({ summary: 'Assignment history of a task, newest first (task.read)' })
  @ApiOkResponse({ type: TaskAssignmentPageDto })
  @ApiBadRequestResponse({ description: 'Invalid limit or cursor' })
  @ApiForbiddenResponse({ description: 'Missing task.read in this project' })
  @ApiNotFoundResponse({ description: 'No such task' })
  list(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ListTaskAssignmentsQueryDto,
  ) {
    return this.assignments.list(req.user, id, query);
  }
}
