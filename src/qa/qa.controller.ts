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
  ApiTags,
} from '@nestjs/swagger';
import { Request } from 'express';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import {
  CreateQaDefectDto,
  CreateQaDefectRetestDto,
  CreateQaQualityApprovalDto,
  CreateQaTestCaseDto,
  CreateQaTestPlanDto,
  CreateQaTestResultDto,
  CreateQaTestRunDto,
  ListQaCasesQueryDto,
  ListQaPlansQueryDto,
  ListQaRunsQueryDto,
  QaDefectResponseDto,
  QaDefectRetestResponseDto,
  QaQualityApprovalResponseDto,
  QaTestCaseListDto,
  QaTestCaseResponseDto,
  QaTestPlanListDto,
  QaTestPlanResponseDto,
  QaTestResultResponseDto,
  QaTestRunListDto,
  QaTestRunResponseDto,
} from './dto/qa.dto';
import { QaService } from './qa.service';

type RequestWithUser = Request & { user: AuthenticatedUser };

@ApiTags('QA')
@ApiBearerAuth()
@Controller('qa')
export class QaController {
  constructor(private readonly qa: QaService) {}

  @Get('test-plans')
  @ApiOkResponse({ type: QaTestPlanListDto })
  @ApiForbiddenResponse({ description: 'Insufficient permission' })
  listPlans(
    @Req() req: RequestWithUser,
    @Query() query: ListQaPlansQueryDto,
  ): Promise<QaTestPlanListDto> {
    return this.qa.listPlans(req.user, query);
  }

  @Post('test-plans')
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to replay its result.',
  })
  @ApiCreatedResponse({ type: QaTestPlanResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid plan or project reference' })
  @ApiConflictResponse({ description: 'Plan reference already exists' })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  createPlan(
    @Req() req: RequestWithUser,
    @Body() dto: CreateQaTestPlanDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<QaTestPlanResponseDto> {
    return this.qa.createPlan(req.user, dto, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }

  @Get('test-cases')
  @ApiOkResponse({ type: QaTestCaseListDto })
  @ApiForbiddenResponse({ description: 'Insufficient permission' })
  listCases(
    @Req() req: RequestWithUser,
    @Query() query: ListQaCasesQueryDto,
  ): Promise<QaTestCaseListDto> {
    return this.qa.listCases(req.user, query);
  }

  @Post('test-cases')
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to replay its result.',
  })
  @ApiCreatedResponse({ type: QaTestCaseResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid test case input' })
  @ApiConflictResponse({ description: 'Case reference already exists' })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  createCase(
    @Req() req: RequestWithUser,
    @Body() dto: CreateQaTestCaseDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<QaTestCaseResponseDto> {
    return this.qa.createCase(req.user, dto, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }

  @Get('test-runs')
  @ApiOkResponse({ type: QaTestRunListDto })
  @ApiForbiddenResponse({ description: 'Insufficient permission' })
  listRuns(
    @Req() req: RequestWithUser,
    @Query() query: ListQaRunsQueryDto,
  ): Promise<QaTestRunListDto> {
    return this.qa.listRuns(req.user, query);
  }

  @Post('test-runs')
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to replay its result.',
  })
  @ApiCreatedResponse({ type: QaTestRunResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid plan/task reference or schedule' })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  createRun(
    @Req() req: RequestWithUser,
    @Body() dto: CreateQaTestRunDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<QaTestRunResponseDto> {
    return this.qa.createRun(req.user, dto, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }

  @Post('test-runs/:id/results')
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to replay its result.',
  })
  @ApiCreatedResponse({ type: QaTestResultResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid run/case/tester/evidence reference' })
  @ApiConflictResponse({ description: 'Result already exists for this run/case' })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  @ApiNotFoundResponse({ description: 'QA test run not found' })
  createResult(
    @Req() req: RequestWithUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateQaTestResultDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<QaTestResultResponseDto> {
    return this.qa.createResult(req.user, id, dto, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }

  @Post('defects')
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to replay its result.',
  })
  @ApiCreatedResponse({ type: QaDefectResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid product/project/task/result reference' })
  @ApiConflictResponse({ description: 'Defect reference already exists' })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  createDefect(
    @Req() req: RequestWithUser,
    @Body() dto: CreateQaDefectDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<QaDefectResponseDto> {
    return this.qa.createDefect(req.user, dto, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }

  @Post('defects/:id/retest')
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to replay its result.',
  })
  @ApiCreatedResponse({ type: QaDefectRetestResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid retest result reference' })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  @ApiNotFoundResponse({ description: 'QA defect not found' })
  createDefectRetest(
    @Req() req: RequestWithUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateQaDefectRetestDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<QaDefectRetestResponseDto> {
    return this.qa.createDefectRetest(req.user, id, dto, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }

  @Post('quality-approvals')
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to replay its result.',
  })
  @ApiCreatedResponse({ type: QaQualityApprovalResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid task or evidence input' })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  createQualityApproval(
    @Req() req: RequestWithUser,
    @Body() dto: CreateQaQualityApprovalDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<QaQualityApprovalResponseDto> {
    return this.qa.createQualityApproval(req.user, dto, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }
}
