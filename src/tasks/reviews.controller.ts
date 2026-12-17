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
  CreateReviewDto,
  ListReviewsQueryDto,
  ListTaskReviewsQueryDto,
  ReviewPageDto,
  ReviewResponseDto,
} from './dto/reviews.dto';
import { ReviewsService } from './reviews.service';

// No @RequirePermissions here: what a user may do depends on the project, so
// the service asks ProjectAccessService.
@ApiTags('Reviews')
@ApiBearerAuth()
@Controller()
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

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
}
