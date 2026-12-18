import { Body, Controller, Get, Param, ParseUUIDPipe, Put, Req } from '@nestjs/common';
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
import { GateRulesResponseDto, ReplaceGateRulesDto } from './dto/gate-rules.dto';
import { GateRulesService } from './gate-rules.service';

// No @RequirePermissions here: what a user may do depends on the project, so
// the service asks ProjectAccessService.
@ApiTags('Gate rules')
@ApiBearerAuth()
@Controller()
export class GateRulesController {
  constructor(private readonly gateRules: GateRulesService) {}

  @Get('projects/:id/gate-rules')
  @ApiOperation({
    summary: "A project's gate rules (gate_rule.read)",
    description:
      'The effective rule for each task type. Types without a rule show the defaults (configured false): QA for Feature, Bug and Release; review and approval for all.',
  })
  @ApiOkResponse({ type: GateRulesResponseDto })
  @ApiForbiddenResponse({ description: 'Missing gate_rule.read in this project' })
  @ApiNotFoundResponse({ description: 'No such project' })
  list(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.gateRules.list(req.user, id);
  }

  @Put('projects/:id/gate-rules')
  @ApiOperation({
    summary: "Replace a project's gate rules (gate_rule.manage)",
    description:
      'Admins and managers only (matrix section 3; not project admins, OQ-1). Replaces every rule in one step; audited.',
  })
  @ApiOkResponse({ type: GateRulesResponseDto })
  @ApiBadRequestResponse({
    description: 'Unknown task type, duplicate type, or bad approver',
  })
  @ApiForbiddenResponse({ description: 'Missing gate_rule.manage in this project' })
  @ApiNotFoundResponse({ description: 'No such project' })
  replace(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReplaceGateRulesDto,
  ) {
    return this.gateRules.replace(req.user, id, dto, { sourceIp: req.ip });
  }
}
