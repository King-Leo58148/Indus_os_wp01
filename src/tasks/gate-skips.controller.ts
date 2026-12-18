import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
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
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Request } from 'express';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { GateSkipResponseDto, SkipGateDto } from './dto/gate-skips.dto';
import { GateSkipsService } from './gate-skips.service';

// No @RequirePermissions here: what a user may do depends on the project, so
// the service asks ProjectAccessService.
@ApiTags('Gate rules')
@ApiBearerAuth()
@Controller()
export class GateSkipsController {
  constructor(private readonly skips: GateSkipsService) {}

  @Post('tasks/:id/gate-skips')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Skip a required gate (workflow.gate.skip)',
    description:
      'Admins, managers and project admins (matrix T-17, T-18). A reason is required. The skip is recorded as an activity event that is never changed or deleted, is audited, and the assignee, reviewer and creator are told. It does not move the task: the next hand-off or transition treats the gate as met, until a newer review or approval request of that kind is made. Not in the API file (gap G2).',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to get the first skip again.',
  })
  @ApiCreatedResponse({ type: GateSkipResponseDto })
  @ApiBadRequestResponse({
    description: 'Unknown gate, invalid input, or an invalid Idempotency-Key',
  })
  @ApiForbiddenResponse({ description: 'Missing workflow.gate.skip in this project' })
  @ApiNotFoundResponse({ description: 'No such task' })
  @ApiConflictResponse({
    description:
      'task_closed, gate_not_required, approval_pending (for the approval gate), or the Idempotency-Key was used with other details',
  })
  @ApiUnprocessableEntityResponse({ description: 'A reason is required' })
  skip(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SkipGateDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.skips.skip(req.user, id, dto, { idempotencyKey, sourceIp: req.ip });
  }
}
