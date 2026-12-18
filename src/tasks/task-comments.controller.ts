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
  ApiTags,
} from '@nestjs/swagger';
import { Request } from 'express';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import {
  CreateTaskCommentDto,
  ListTaskCommentsQueryDto,
  TaskCommentPageDto,
  TaskCommentResponseDto,
  UpdateTaskCommentDto,
} from './dto/task-comments.dto';
import { TaskCommentsService } from './task-comments.service';

// No @RequirePermissions here: what a user may do depends on the project, so
// the service asks ProjectAccessService.
@ApiTags('Task Comments')
@ApiBearerAuth()
@Controller('tasks/:id/comments')
export class TaskCommentsController {
  constructor(private readonly comments: TaskCommentsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Comment on a task, optionally as a reply (task.comment.create)',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to get the same comment.',
  })
  @ApiCreatedResponse({ type: TaskCommentResponseDto })
  @ApiBadRequestResponse({
    description: 'Invalid input, or parentId is not on this task',
  })
  @ApiForbiddenResponse({ description: 'Missing task.comment.create in this project' })
  @ApiNotFoundResponse({ description: 'No such task' })
  @ApiConflictResponse({ description: 'The Idempotency-Key was used with other details' })
  create(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) taskId: string,
    @Body() dto: CreateTaskCommentDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.comments.create(req.user, taskId, dto, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }

  @Get()
  @ApiOperation({ summary: 'Comments on a task, oldest first (task.comment.read)' })
  @ApiOkResponse({ type: TaskCommentPageDto })
  @ApiBadRequestResponse({ description: 'Invalid limit or cursor' })
  @ApiForbiddenResponse({ description: 'Missing task.comment.read in this project' })
  @ApiNotFoundResponse({ description: 'No such task' })
  listForTask(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) taskId: string,
    @Query() query: ListTaskCommentsQueryDto,
  ) {
    return this.comments.listForTask(req.user, taskId, query);
  }

  @Patch(':commentId')
  @ApiOperation({ summary: 'Edit your own comment (task.comment.edit.own)' })
  @ApiOkResponse({ type: TaskCommentResponseDto })
  @ApiForbiddenResponse({
    description: 'Not the author, or missing task.comment.edit.own',
  })
  @ApiNotFoundResponse({ description: 'No such task or comment' })
  update(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) taskId: string,
    @Param('commentId', ParseUUIDPipe) commentId: string,
    @Body() dto: UpdateTaskCommentDto,
  ) {
    return this.comments.update(req.user, taskId, commentId, dto, req.ip);
  }

  @Delete(':commentId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary:
      'Delete a comment (task.comment.delete.own, or task.comment.delete.any for someone else’s)',
  })
  @ApiNoContentResponse()
  @ApiForbiddenResponse({ description: 'Missing task.comment.delete.own/any' })
  @ApiNotFoundResponse({ description: 'No such task or comment' })
  async remove(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) taskId: string,
    @Param('commentId', ParseUUIDPipe) commentId: string,
  ): Promise<void> {
    await this.comments.remove(req.user, taskId, commentId, req.ip);
  }
}
