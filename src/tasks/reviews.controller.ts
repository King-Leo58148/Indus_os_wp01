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
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Request } from 'express';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import {
  CancelReviewDto,
  CompleteReviewDto,
  CompleteReviewResultDto,
  CreateReviewCommentDto,
  CreateReviewDto,
  ListReviewsQueryDto,
  ListTaskReviewsQueryDto,
  ReviewCommentPageDto,
  ReviewCommentResponseDto,
  ReviewPageDto,
  ReviewResponseDto,
} from './dto/reviews.dto';
import { ReviewActionsService } from './review-actions.service';
import { ReviewsService } from './reviews.service';

// No @RequirePermissions here: what a user may do depends on the project, so
// the service asks ProjectAccessService.
@ApiTags('Reviews')
@ApiBearerAuth()
@Controller()
export class ReviewsController {
  constructor(
    private readonly reviews: ReviewsService,
    private readonly actions: ReviewActionsService,
  ) {}

  @Post('tasks/:id/reviews')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Request a review of a task (review.create)',
    description:
      'The reviewer must be a project member, not a viewer, and not the assignee. The reviewer is notified.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to get the same review.',
  })
  @ApiCreatedResponse({ type: ReviewResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid input, or the reviewer cannot review' })
  @ApiForbiddenResponse({ description: 'Missing review.create in this project' })
  @ApiNotFoundResponse({ description: 'No such task' })
  @ApiConflictResponse({ description: 'The Idempotency-Key was used with other details' })
  @ApiUnprocessableEntityResponse({ description: 'The reviewer is the assignee' })
  create(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateReviewDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.reviews.create(req.user, id, dto, { idempotencyKey, sourceIp: req.ip });
  }

  @Get('tasks/:id/reviews')
  @ApiOperation({ summary: 'Reviews of a task, newest first (review.read)' })
  @ApiOkResponse({ type: ReviewPageDto })
  @ApiBadRequestResponse({ description: 'Invalid limit or cursor' })
  @ApiForbiddenResponse({ description: 'Missing review.read in this project' })
  @ApiNotFoundResponse({ description: 'No such task' })
  listForTask(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ListTaskReviewsQueryDto,
  ) {
    return this.reviews.listForTask(req.user, id, query);
  }

  @Get('reviews')
  @ApiOperation({
    summary: 'List reviews, newest first',
    description:
      'Only reviews of tasks in projects the caller can read. An admin sees all.',
  })
  @ApiOkResponse({ type: ReviewPageDto })
  @ApiBadRequestResponse({ description: 'Invalid filter, limit or cursor' })
  list(
    @Req() req: Request & { user: AuthenticatedUser },
    @Query() query: ListReviewsQueryDto,
  ) {
    return this.reviews.list(req.user, query);
  }

  @Get('reviews/:id')
  @ApiOperation({ summary: 'Get a review (review.read)' })
  @ApiOkResponse({ type: ReviewResponseDto })
  @ApiForbiddenResponse({ description: 'Missing review.read in the review’s project' })
  @ApiNotFoundResponse({ description: 'No such review' })
  findOne(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.reviews.findOne(req.user, id);
  }

  @Post('reviews/:id/complete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Record the outcome of a review (review.complete)',
    description:
      'Only the named reviewer, or an admin (audited as an override). A decided or cancelled review cannot change. With a passing outcome plus approverId and approvalDueAt, it also asks that manager for final approval and moves the task to Awaiting Approval (the task must be in review or QA and pass the QA and review gates: 409 qa_required, review_required). Otherwise only the outcome is recorded.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'Repeat the same request with the same key to get the first result again.',
  })
  @ApiOkResponse({ type: CompleteReviewResultDto })
  @ApiBadRequestResponse({
    description: 'Invalid outcome, a missing summary, or an invalid Idempotency-Key',
  })
  @ApiForbiddenResponse({ description: 'Not the named reviewer, or no review.complete' })
  @ApiNotFoundResponse({ description: 'No such review' })
  @ApiConflictResponse({
    description: 'review_not_pending, or the Idempotency-Key was used with other details',
  })
  complete(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CompleteReviewDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.actions.complete(req.user, id, dto, { idempotencyKey, sourceIp: req.ip });
  }

  @Post('reviews/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Cancel a pending review (review.create)',
    description:
      'A reason is required. The person who requested the review may cancel it; an admin or project admin may as an audited override. This is not in the API file (G8).',
  })
  @ApiOkResponse({ type: ReviewResponseDto })
  @ApiForbiddenResponse({ description: 'Not the requester or a project admin' })
  @ApiNotFoundResponse({ description: 'No such review' })
  @ApiConflictResponse({ description: 'review_not_pending' })
  @ApiUnprocessableEntityResponse({ description: 'A reason is required' })
  cancel(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelReviewDto,
  ) {
    return this.actions.cancel(req.user, id, dto, { sourceIp: req.ip });
  }

  @Post('reviews/:id/comments')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Comment on a review (review.comment)' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to get the same comment.',
  })
  @ApiCreatedResponse({ type: ReviewCommentResponseDto })
  @ApiBadRequestResponse({
    description: 'Invalid body, or parentId is not on this review',
  })
  @ApiForbiddenResponse({ description: 'Missing review.comment in this project' })
  @ApiNotFoundResponse({ description: 'No such review' })
  @ApiConflictResponse({ description: 'The Idempotency-Key was used with other details' })
  comment(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateReviewCommentDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.actions.comment(req.user, id, dto, { idempotencyKey });
  }

  @Get('reviews/:id/comments')
  @ApiOperation({
    summary: 'Comments on a review, oldest first (review.read)',
    description: 'Not in the API file (G4); needed to read what comment posts.',
  })
  @ApiOkResponse({ type: ReviewCommentPageDto })
  @ApiBadRequestResponse({ description: 'Invalid limit or cursor' })
  @ApiForbiddenResponse({ description: 'Missing review.read in this project' })
  @ApiNotFoundResponse({ description: 'No such review' })
  listComments(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ListTaskReviewsQueryDto,
  ) {
    return this.actions.listComments(req.user, id, query);
  }
}
