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
import { ApprovalDecisionsService } from './approval-decisions.service';
import { ApprovalsService } from './approvals.service';
import {
  ApprovalPageDto,
  ApprovalResponseDto,
  CreateApprovalDto,
  DecideApprovalDto,
  ListApprovalsQueryDto,
  ListTaskApprovalsQueryDto,
} from './dto/approvals.dto';

// No @RequirePermissions here: what a user may do depends on the project, so
// the service asks ProjectAccessService.
@ApiTags('Approvals')
@ApiBearerAuth()
@Controller()
export class ApprovalsController {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly decisions: ApprovalDecisionsService,
  ) {}

  @Post('tasks/:id/approvals')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Request approval of a task (approval.request.create)',
    description:
      'The approver must be a project member with the manager role, and not the requester, the assignee or the reviewer. One request can wait per task. The task does not move: use the review hand-off for that.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to get the same approval.',
  })
  @ApiCreatedResponse({ type: ApprovalResponseDto })
  @ApiBadRequestResponse({
    description: 'Invalid input, or an approver who cannot approve',
  })
  @ApiForbiddenResponse({
    description: 'Missing approval.request.create in this project',
  })
  @ApiNotFoundResponse({ description: 'No such task' })
  @ApiConflictResponse({
    description:
      'approval_pending, task_closed, or the Idempotency-Key was used with other details',
  })
  @ApiUnprocessableEntityResponse({
    description: 'The approver is the requester, the assignee or the reviewer',
  })
  create(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateApprovalDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.approvals.create(req.user, id, dto, { idempotencyKey, sourceIp: req.ip });
  }

  @Get('tasks/:id/approvals')
  @ApiOperation({ summary: 'Approvals of a task, newest first (approval.read)' })
  @ApiOkResponse({ type: ApprovalPageDto })
  @ApiBadRequestResponse({ description: 'Invalid limit or cursor' })
  @ApiForbiddenResponse({ description: 'Missing approval.read in this project' })
  @ApiNotFoundResponse({ description: 'No such task' })
  listForTask(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ListTaskApprovalsQueryDto,
  ) {
    return this.approvals.listForTask(req.user, id, query);
  }

  @Get('approvals')
  @ApiOperation({
    summary: 'List approvals, newest first',
    description:
      'Only approvals of tasks in projects the caller can read. An admin sees all.',
  })
  @ApiOkResponse({ type: ApprovalPageDto })
  @ApiBadRequestResponse({ description: 'Invalid filter, limit or cursor' })
  list(
    @Req() req: Request & { user: AuthenticatedUser },
    @Query() query: ListApprovalsQueryDto,
  ) {
    return this.approvals.list(req.user, query);
  }

  @Get('approvals/:id')
  @ApiOperation({ summary: 'Get an approval (approval.read)' })
  @ApiOkResponse({ type: ApprovalResponseDto })
  @ApiForbiddenResponse({
    description: 'Missing approval.read in the approval’s project',
  })
  @ApiNotFoundResponse({ description: 'No such approval' })
  findOne(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.approvals.findOne(req.user, id);
  }

  @Post('approvals/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Cancel a pending approval request (approval.cancel)',
    description:
      'The person who requested it, or a lead (admin, manager, project admin). A task waiting in Awaiting Approval goes back to In Review.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'Repeat the same request with the same key to get the first result again.',
  })
  @ApiOkResponse({ type: ApprovalResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid Idempotency-Key' })
  @ApiForbiddenResponse({ description: 'Not the requester or a lead' })
  @ApiNotFoundResponse({ description: 'No such approval' })
  @ApiConflictResponse({
    description:
      'approval_not_pending, or the Idempotency-Key was used with other details',
  })
  cancel(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.approvals.cancel(req.user, id, { idempotencyKey, sourceIp: req.ip });
  }

  @Post('approvals/:id/decisions')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Decide an approval (approval.decide)',
    description:
      'Only the named approver, or an admin as an audited override. The person who requested the approval can never decide it, an admin included. A rejection or a request for changes needs a comment. A decision is final and is never changed or deleted. For a task waiting in Awaiting Approval, a rejection cancels it and a request for changes sends it back to In Progress. Returns 200, not 201 (matrix T-13: the API file says 201, G1).',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'Repeat the same request with the same key to get the first result again.',
  })
  @ApiOkResponse({ type: ApprovalResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid decision or Idempotency-Key' })
  @ApiForbiddenResponse({ description: 'Not the named approver, or the requester' })
  @ApiNotFoundResponse({ description: 'No such approval' })
  @ApiConflictResponse({
    description:
      'approval_not_pending, or the Idempotency-Key was used with other details',
  })
  @ApiUnprocessableEntityResponse({ description: 'A comment is required' })
  decide(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DecideApprovalDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.decisions.decide(req.user, id, dto, { idempotencyKey, sourceIp: req.ip });
  }
}
