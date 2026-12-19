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
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Request } from 'express';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import {
  AddReleaseApprovalDto,
  AddReleaseDefectDto,
  AddReleaseEvidenceDto,
  AddReleaseTaskDto,
  CreateDeploymentDto,
  CreateDeploymentRollbackDto,
  CreateReleaseDto,
  DeploymentResponseDto,
  DeploymentRollbackResponseDto,
  ListReleasesQueryDto,
  ReleaseApprovalResponseDto,
  ReleaseDefectResponseDto,
  ReleaseEvidenceResponseDto,
  ReleaseListDto,
  ReleaseResponseDto,
  ReleaseTaskResponseDto,
} from './dto/releases.dto';
import { ReleasesService } from './releases.service';

type RequestWithUser = Request & { user: AuthenticatedUser };

@ApiTags('Releases')
@ApiBearerAuth()
@Controller('releases')
export class ReleasesController {
  constructor(private readonly releases: ReleasesService) {}

  @Get()
  @ApiOkResponse({ type: ReleaseListDto })
  @ApiForbiddenResponse({ description: 'Insufficient permission' })
  list(
    @Req() req: RequestWithUser,
    @Query() query: ListReleasesQueryDto,
  ): Promise<ReleaseListDto> {
    return this.releases.list(req.user, query);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to replay its result.',
  })
  @ApiCreatedResponse({ type: ReleaseResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid release input' })
  @ApiConflictResponse({ description: 'Release version already exists' })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  create(
    @Req() req: RequestWithUser,
    @Body() dto: CreateReleaseDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<ReleaseResponseDto> {
    return this.releases.create(req.user, dto, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }

  @Post(':id/tasks')
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to replay its result.',
  })
  @ApiCreatedResponse({ type: ReleaseTaskResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid canonical task' })
  @ApiConflictResponse({ description: 'Task already included' })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  addTask(
    @Req() req: RequestWithUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddReleaseTaskDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<ReleaseTaskResponseDto> {
    return this.releases.addTask(req.user, id, dto, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }

  @Post(':id/defects')
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to replay its result.',
  })
  @ApiCreatedResponse({ type: ReleaseDefectResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid product defect' })
  @ApiConflictResponse({ description: 'Defect already included' })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  addDefect(
    @Req() req: RequestWithUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddReleaseDefectDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<ReleaseDefectResponseDto> {
    return this.releases.addDefect(req.user, id, dto, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }

  @Post(':id/evidence')
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to replay its result.',
  })
  @ApiCreatedResponse({ type: ReleaseEvidenceResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid passing QA evidence reference' })
  @ApiConflictResponse({ description: 'Evidence already added' })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  addEvidence(
    @Req() req: RequestWithUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddReleaseEvidenceDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<ReleaseEvidenceResponseDto> {
    return this.releases.addEvidence(req.user, id, dto, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }

  @Post(':id/approvals')
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to replay its result.',
  })
  @ApiCreatedResponse({ type: ReleaseApprovalResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid approved QA approval reference' })
  @ApiConflictResponse({ description: 'Approval already added' })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  addApproval(
    @Req() req: RequestWithUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddReleaseApprovalDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<ReleaseApprovalResponseDto> {
    return this.releases.addApproval(req.user, id, dto, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }

  @Post(':id/ready')
  @HttpCode(HttpStatus.OK)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to replay its result.',
  })
  @ApiOkResponse({ type: ReleaseResponseDto })
  @ApiConflictResponse({ description: 'Missing tasks, QA evidence or approval' })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  markReady(
    @Req() req: RequestWithUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<ReleaseResponseDto> {
    return this.releases.markReady(req.user, id, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }

  @Post(':id/deployments')
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to replay its result.',
  })
  @ApiCreatedResponse({ type: DeploymentResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid deployment input' })
  @ApiConflictResponse({ description: 'Release is not ready' })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  createDeployment(
    @Req() req: RequestWithUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateDeploymentDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<DeploymentResponseDto> {
    return this.releases.createDeployment(req.user, id, dto, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }

  @Post('deployments/:id/rollback')
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to replay its result.',
  })
  @ApiCreatedResponse({ type: DeploymentRollbackResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid rollback reason' })
  @ApiConflictResponse({
    description: 'Deployment is not deployed or already rolled back',
  })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  rollback(
    @Req() req: RequestWithUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateDeploymentRollbackDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<DeploymentRollbackResponseDto> {
    return this.releases.rollback(req.user, id, dto, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }
}
