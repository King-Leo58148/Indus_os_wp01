import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  QaDefect,
  QaDefectRetest,
  QaDefectStatus,
  QaPlanStatus,
  QaQualityApproval,
  QaRetestOutcome,
  QaRunStatus,
  QaTestCase,
  QaTestEvidence,
  QaTestPlan,
  QaTestResult,
  QaTestRun,
  UserStatus,
} from '@prisma/client';
import { randomUUID } from 'crypto';
import { IAuditWriter, IEventBus } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { ProductsService } from '../products/products.service';
import {
  checkIdempotencyKey,
  lostRace,
  replayStored,
  requestHashOf,
  storeResponse,
} from '../tasks/idempotency';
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
  QaTestEvidenceResponseDto,
  QaTestPlanListDto,
  QaTestPlanResponseDto,
  QaTestResultResponseDto,
  QaTestRunListDto,
  QaTestRunResponseDto,
  QaTestStepDto,
} from './dto/qa.dto';

type QaTestResultWithEvidence = QaTestResult & {
  evidence: QaTestEvidence[];
};

const toPlan = (plan: QaTestPlan): QaTestPlanResponseDto => ({
  id: plan.id,
  productId: plan.productId,
  projectId: plan.projectId,
  reference: plan.reference,
  title: plan.title,
  scope: plan.scope,
  objectives: plan.objectives,
  environment: plan.environment,
  entryCriteria: plan.entryCriteria,
  exitCriteria: plan.exitCriteria,
  scheduledStart: plan.scheduledStart?.toISOString() ?? null,
  scheduledEnd: plan.scheduledEnd?.toISOString() ?? null,
  status: plan.status,
  createdBy: plan.createdBy,
  createdAt: plan.createdAt.toISOString(),
  updatedAt: plan.updatedAt.toISOString(),
});

const toCase = (testCase: QaTestCase): QaTestCaseResponseDto => ({
  id: testCase.id,
  planId: testCase.planId,
  reference: testCase.reference,
  title: testCase.title,
  objective: testCase.objective,
  preconditions: testCase.preconditions,
  steps: testCase.steps as unknown as QaTestStepDto[],
  expectedResult: testCase.expectedResult,
  createdBy: testCase.createdBy,
  createdAt: testCase.createdAt.toISOString(),
  updatedAt: testCase.updatedAt.toISOString(),
});

const toRun = (run: QaTestRun): QaTestRunResponseDto => ({
  id: run.id,
  planId: run.planId,
  taskId: run.taskId,
  title: run.title,
  environment: run.environment,
  status: run.status,
  startedAt: run.startedAt?.toISOString() ?? null,
  completedAt: run.completedAt?.toISOString() ?? null,
  createdBy: run.createdBy,
  createdAt: run.createdAt.toISOString(),
  updatedAt: run.updatedAt.toISOString(),
});

const toEvidence = (evidence: QaTestEvidence): QaTestEvidenceResponseDto => ({
  id: evidence.id,
  resultId: evidence.resultId,
  storageKey: evidence.storageKey,
  originalName: evidence.originalName,
  mimeType: evidence.mimeType,
  sizeBytes: evidence.sizeBytes,
  createdBy: evidence.createdBy,
  createdAt: evidence.createdAt.toISOString(),
});

const toResult = (result: QaTestResultWithEvidence): QaTestResultResponseDto => ({
  id: result.id,
  runId: result.runId,
  caseId: result.caseId,
  status: result.status,
  actualResult: result.actualResult,
  testerId: result.testerId,
  completedAt: result.completedAt.toISOString(),
  evidence: result.evidence.map(toEvidence),
  createdBy: result.createdBy,
  createdAt: result.createdAt.toISOString(),
});

const toDefect = (defect: QaDefect): QaDefectResponseDto => ({
  id: defect.id,
  productId: defect.productId,
  projectId: defect.projectId,
  taskId: defect.taskId,
  testResultId: defect.testResultId,
  reference: defect.reference,
  title: defect.title,
  description: defect.description,
  reproduction: defect.reproduction,
  expectedActual: defect.expectedActual,
  severity: defect.severity,
  priority: defect.priority,
  status: defect.status,
  assigneeId: defect.assigneeId,
  fixVersion: defect.fixVersion,
  createdBy: defect.createdBy,
  createdAt: defect.createdAt.toISOString(),
  updatedAt: defect.updatedAt.toISOString(),
});

const toRetest = (retest: QaDefectRetest): QaDefectRetestResponseDto => ({
  id: retest.id,
  defectId: retest.defectId,
  testResultId: retest.testResultId,
  outcome: retest.outcome,
  notes: retest.notes,
  evidenceRefs: retest.evidenceRefs,
  retestedBy: retest.retestedBy,
  retestedAt: retest.retestedAt.toISOString(),
  createdBy: retest.createdBy,
  createdAt: retest.createdAt.toISOString(),
});

const toApproval = (approval: QaQualityApproval): QaQualityApprovalResponseDto => ({
  id: approval.id,
  productId: approval.productId,
  taskId: approval.taskId,
  recommendation: approval.recommendation,
  decision: approval.decision,
  evidenceJson: approval.evidenceJson as Record<string, unknown>,
  createdBy: approval.createdBy,
  createdAt: approval.createdAt.toISOString(),
});

@Injectable()
export class QaService {
  private readonly logger = new Logger(QaService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly products: ProductsService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
    @Inject(CONTRACTS_TOKENS.EVENT_BUS)
    private readonly eventBus: IEventBus,
  ) {}

  async listPlans(
    user: AuthenticatedUser,
    query: ListQaPlansQueryDto,
  ): Promise<QaTestPlanListDto> {
    await this.products.requireProductAccess(user, query.productId, 'product.read');
    const plans = await this.prisma.qaTestPlan.findMany({
      where: { productId: query.productId, deletedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return { data: plans.map(toPlan) };
  }

  async createPlan(
    user: AuthenticatedUser,
    dto: CreateQaTestPlanDto,
    { idempotencyKey, sourceIp }: { idempotencyKey?: string; sourceIp?: string } = {},
  ): Promise<QaTestPlanResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    const product = await this.products.requireProductAccess(
      user,
      dto.productId,
      'product.update',
    );
    await this.assertProject(product.orgId, dto.projectId);
    const scheduledStart = dto.scheduledStart ? new Date(dto.scheduledStart) : null;
    const scheduledEnd = dto.scheduledEnd ? new Date(dto.scheduledEnd) : null;
    this.assertDateRange(scheduledStart, scheduledEnd, 'scheduled');
    const requestHash = requestHashOf([
      dto.productId,
      dto.projectId,
      dto.reference,
      dto.title,
      dto.scope,
      dto.objectives,
      dto.environment,
      dto.entryCriteria ?? null,
      dto.exitCriteria ?? null,
      dto.scheduledStart ?? null,
      dto.scheduledEnd ?? null,
      dto.status ?? QaPlanStatus.DRAFT,
    ]);
    const replay = (key: string) =>
      replayStored<QaTestPlanResponseDto>(
        this.prisma,
        user.userId,
        'POST /qa/test-plans',
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }

    let plan: QaTestPlan;
    try {
      plan = await this.prisma.$transaction(async (tx) => {
        const created = await tx.qaTestPlan.create({
          data: {
            productId: dto.productId,
            projectId: dto.projectId,
            reference: dto.reference,
            title: dto.title,
            scope: dto.scope,
            objectives: dto.objectives,
            environment: dto.environment,
            entryCriteria: dto.entryCriteria ?? null,
            exitCriteria: dto.exitCriteria ?? null,
            scheduledStart,
            scheduledEnd,
            status: dto.status ?? QaPlanStatus.DRAFT,
            createdBy: user.userId,
          },
        });
        await tx.activityEvent.create({
          data: {
            orgId: product.orgId,
            entityType: 'qa_test_plan',
            entityId: created.id,
            actorId: user.userId,
            eventType: 'qa.test_plan_created',
            afterJson: toPlan(created) as unknown as Prisma.InputJsonObject,
          },
        });
        if (idempotencyKey) {
          await storeResponse(
            tx,
            user.userId,
            'POST /qa/test-plans',
            idempotencyKey,
            requestHash,
            toPlan(created),
          );
        }
        return created;
      });
    } catch (error) {
      if (idempotencyKey && lostRace(error)) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }
      this.throwDuplicate(error, 'qa_plan_reference_taken');
    }

    const response = toPlan(plan);
    await this.audit(
      user,
      'QA_TEST_PLAN_CREATED',
      'qa_test_plans',
      plan.id,
      { ...response },
      sourceIp,
    );
    return response;
  }

  async listCases(
    user: AuthenticatedUser,
    query: ListQaCasesQueryDto,
  ): Promise<QaTestCaseListDto> {
    const plan = await this.plan(query.planId);
    await this.products.requireProductAccess(user, plan.productId, 'product.read');
    const cases = await this.prisma.qaTestCase.findMany({
      where: { planId: query.planId, deletedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return { data: cases.map(toCase) };
  }

  async createCase(
    user: AuthenticatedUser,
    dto: CreateQaTestCaseDto,
    { idempotencyKey, sourceIp }: { idempotencyKey?: string; sourceIp?: string } = {},
  ): Promise<QaTestCaseResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    const plan = await this.plan(dto.planId);
    const product = await this.products.requireProductAccess(
      user,
      plan.productId,
      'product.update',
    );
    const requestHash = requestHashOf([
      dto.planId,
      dto.reference,
      dto.title,
      dto.objective,
      dto.preconditions ?? null,
      dto.steps,
      dto.expectedResult,
    ]);
    const replay = (key: string) =>
      replayStored<QaTestCaseResponseDto>(
        this.prisma,
        user.userId,
        'POST /qa/test-cases',
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }
    let testCase: QaTestCase;
    try {
      testCase = await this.prisma.$transaction(async (tx) => {
        const created = await tx.qaTestCase.create({
          data: {
            planId: dto.planId,
            reference: dto.reference,
            title: dto.title,
            objective: dto.objective,
            preconditions: dto.preconditions ?? null,
            steps: dto.steps as unknown as Prisma.InputJsonValue,
            expectedResult: dto.expectedResult,
            createdBy: user.userId,
          },
        });
        await tx.activityEvent.create({
          data: {
            orgId: product.orgId,
            entityType: 'qa_test_case',
            entityId: created.id,
            actorId: user.userId,
            eventType: 'qa.test_case_created',
            afterJson: toCase(created) as unknown as Prisma.InputJsonObject,
          },
        });
        if (idempotencyKey) {
          await storeResponse(
            tx,
            user.userId,
            'POST /qa/test-cases',
            idempotencyKey,
            requestHash,
            toCase(created),
          );
        }
        return created;
      });
    } catch (error) {
      if (idempotencyKey && lostRace(error)) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }
      this.throwDuplicate(error, 'qa_case_reference_taken');
    }

    const response = toCase(testCase);
    await this.audit(
      user,
      'QA_TEST_CASE_CREATED',
      'qa_test_cases',
      testCase.id,
      { ...response },
      sourceIp,
    );
    return response;
  }

  async listRuns(
    user: AuthenticatedUser,
    query: ListQaRunsQueryDto,
  ): Promise<QaTestRunListDto> {
    const plan = await this.plan(query.planId);
    await this.products.requireProductAccess(user, plan.productId, 'product.read');
    const runs = await this.prisma.qaTestRun.findMany({
      where: { planId: query.planId, deletedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return { data: runs.map(toRun) };
  }

  async createRun(
    user: AuthenticatedUser,
    dto: CreateQaTestRunDto,
    { idempotencyKey, sourceIp }: { idempotencyKey?: string; sourceIp?: string } = {},
  ): Promise<QaTestRunResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    const plan = await this.plan(dto.planId);
    const product = await this.products.requireProductAccess(
      user,
      plan.productId,
      'product.update',
    );
    await this.assertTask(product.orgId, plan.projectId, dto.taskId);
    const startedAt = dto.startedAt ? new Date(dto.startedAt) : null;
    const completedAt = dto.completedAt ? new Date(dto.completedAt) : null;
    this.assertDateRange(startedAt, completedAt, 'run');
    const requestHash = requestHashOf([
      dto.planId,
      dto.taskId,
      dto.title,
      dto.environment,
      dto.status ?? QaRunStatus.PLANNED,
      dto.startedAt ?? null,
      dto.completedAt ?? null,
    ]);
    const replay = (key: string) =>
      replayStored<QaTestRunResponseDto>(
        this.prisma,
        user.userId,
        'POST /qa/test-runs',
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }

    let run: QaTestRun;
    try {
      run = await this.prisma.$transaction(async (tx) => {
        const created = await tx.qaTestRun.create({
          data: {
            planId: dto.planId,
            taskId: dto.taskId,
            title: dto.title,
            environment: dto.environment,
            status: dto.status ?? QaRunStatus.PLANNED,
            startedAt,
            completedAt,
            createdBy: user.userId,
          },
        });
        await tx.activityEvent.create({
          data: {
            orgId: product.orgId,
            entityType: 'qa_test_run',
            entityId: created.id,
            actorId: user.userId,
            eventType: 'qa.test_run_created',
            afterJson: toRun(created) as unknown as Prisma.InputJsonObject,
          },
        });
        if (idempotencyKey) {
          await storeResponse(
            tx,
            user.userId,
            'POST /qa/test-runs',
            idempotencyKey,
            requestHash,
            toRun(created),
          );
        }
        return created;
      });
    } catch (error) {
      if (idempotencyKey && lostRace(error)) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }
      this.throwDuplicate(error, 'qa_run_already_exists');
    }

    const response = toRun(run);
    await this.audit(
      user,
      'QA_TEST_RUN_CREATED',
      'qa_test_runs',
      run.id,
      { ...response },
      sourceIp,
    );
    return response;
  }

  async createResult(
    user: AuthenticatedUser,
    runId: string,
    dto: CreateQaTestResultDto,
    { idempotencyKey, sourceIp }: { idempotencyKey?: string; sourceIp?: string } = {},
  ): Promise<QaTestResultResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    const run = await this.prisma.qaTestRun.findFirst({
      where: { id: runId, deletedAt: null },
      include: { plan: { select: { productId: true, projectId: true } } },
    });
    if (!run) throw new NotFoundException('QA test run not found');
    const product = await this.products.requireProductAccess(
      user,
      run.plan.productId,
      'product.update',
    );
    const testCase = await this.prisma.qaTestCase.findFirst({
      where: { id: dto.caseId, planId: run.planId, deletedAt: null },
      select: { id: true },
    });
    if (!testCase) {
      throw new BadRequestException('caseId must belong to this test run plan');
    }
    await this.assertActiveUser(dto.testerId);
    const requestHash = requestHashOf([
      runId,
      dto.caseId,
      dto.status,
      dto.actualResult,
      dto.testerId,
      dto.evidence ?? [],
    ]);
    const replay = (key: string) =>
      replayStored<QaTestResultResponseDto>(
        this.prisma,
        user.userId,
        'POST /qa/test-runs/{id}/results',
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }

    let result: QaTestResultWithEvidence;
    try {
      result = await this.prisma.$transaction(async (tx) => {
        const created = await tx.qaTestResult.create({
          data: {
            runId,
            caseId: dto.caseId,
            status: dto.status,
            actualResult: dto.actualResult,
            testerId: dto.testerId,
            createdBy: user.userId,
          },
        });
        if (dto.evidence && dto.evidence.length > 0) {
          await tx.qaTestEvidence.createMany({
            data: dto.evidence.map((evidence) => ({
              resultId: created.id,
              storageKey: evidence.storageKey,
              originalName: evidence.originalName,
              mimeType: evidence.mimeType,
              sizeBytes: evidence.sizeBytes,
              createdBy: user.userId,
            })),
          });
        }
        const withEvidence = await tx.qaTestResult.findUniqueOrThrow({
          where: { id: created.id },
          include: { evidence: { orderBy: { createdAt: 'asc' } } },
        });
        await tx.activityEvent.create({
          data: {
            orgId: product.orgId,
            entityType: 'qa_test_result',
            entityId: created.id,
            actorId: user.userId,
            eventType: 'qa.test_result_created',
            afterJson: toResult(withEvidence) as unknown as Prisma.InputJsonObject,
          },
        });
        if (idempotencyKey) {
          await storeResponse(
            tx,
            user.userId,
            'POST /qa/test-runs/{id}/results',
            idempotencyKey,
            requestHash,
            toResult(withEvidence),
          );
        }
        return withEvidence;
      });
    } catch (error) {
      if (idempotencyKey && lostRace(error)) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }
      this.throwDuplicate(error, 'qa_result_already_exists');
    }

    const response = toResult(result);
    await this.eventBus.emit({
      eventName: 'qa.completed',
      recordId: result.id,
      actorId: user.userId,
      timestamp: new Date().toISOString(),
      correlationId: randomUUID(),
      idempotencyKey: randomUUID(),
      orgId: product.orgId,
      schemaVersion: '1',
      payload: {
        taskId: run.taskId,
        status: result.status,
        caseId: result.caseId,
        evidenceRefs: result.evidence.map((evidence) => evidence.storageKey),
      },
    });
    await this.audit(
      user,
      'QA_TEST_RESULT_CREATED',
      'qa_test_results',
      result.id,
      { ...response },
      sourceIp,
    );
    return response;
  }

  async createDefect(
    user: AuthenticatedUser,
    dto: CreateQaDefectDto,
    { idempotencyKey, sourceIp }: { idempotencyKey?: string; sourceIp?: string } = {},
  ): Promise<QaDefectResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    const product = await this.products.requireProductAccess(
      user,
      dto.productId,
      'product.update',
    );
    await this.assertProject(product.orgId, dto.projectId);
    if (dto.taskId) {
      await this.assertTask(product.orgId, dto.projectId, dto.taskId);
    }
    if (dto.testResultId) {
      const testResult = await this.prisma.qaTestResult.findFirst({
        where: {
          id: dto.testResultId,
          deletedAt: null,
          run: {
            taskId: dto.taskId ?? undefined,
            plan: { productId: dto.productId, projectId: dto.projectId },
          },
        },
        select: { id: true },
      });
      if (!testResult) {
        throw new BadRequestException(
          'testResultId must belong to this product/project/task',
        );
      }
    }
    if (dto.assigneeId) await this.assertActiveUser(dto.assigneeId);
    const requestHash = requestHashOf([
      dto.productId,
      dto.projectId,
      dto.taskId ?? null,
      dto.testResultId ?? null,
      dto.reference,
      dto.title,
      dto.description,
      dto.reproduction ?? null,
      dto.expectedActual ?? null,
      dto.severity,
      dto.priority,
      dto.status ?? QaDefectStatus.OPEN,
      dto.assigneeId ?? null,
      dto.fixVersion ?? null,
    ]);
    const replay = (key: string) =>
      replayStored<QaDefectResponseDto>(
        this.prisma,
        user.userId,
        'POST /qa/defects',
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }

    let defect: QaDefect;
    try {
      defect = await this.prisma.$transaction(async (tx) => {
        const created = await tx.qaDefect.create({
          data: {
            productId: dto.productId,
            projectId: dto.projectId,
            taskId: dto.taskId ?? null,
            testResultId: dto.testResultId ?? null,
            reference: dto.reference,
            title: dto.title,
            description: dto.description,
            reproduction: dto.reproduction ?? null,
            expectedActual: dto.expectedActual ?? null,
            severity: dto.severity,
            priority: dto.priority,
            status: dto.status ?? 'OPEN',
            assigneeId: dto.assigneeId ?? null,
            fixVersion: dto.fixVersion ?? null,
            createdBy: user.userId,
          },
        });
        await tx.activityEvent.create({
          data: {
            orgId: product.orgId,
            entityType: 'qa_defect',
            entityId: created.id,
            actorId: user.userId,
            eventType: 'qa.defect_created',
            afterJson: toDefect(created) as unknown as Prisma.InputJsonObject,
          },
        });
        if (idempotencyKey) {
          await storeResponse(
            tx,
            user.userId,
            'POST /qa/defects',
            idempotencyKey,
            requestHash,
            toDefect(created),
          );
        }
        return created;
      });
    } catch (error) {
      if (idempotencyKey && lostRace(error)) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }
      this.throwDuplicate(error, 'qa_defect_reference_taken');
    }

    const response = toDefect(defect);
    await this.audit(
      user,
      'QA_DEFECT_CREATED',
      'qa_defects',
      defect.id,
      { ...response },
      sourceIp,
    );
    return response;
  }

  async createDefectRetest(
    user: AuthenticatedUser,
    defectId: string,
    dto: CreateQaDefectRetestDto,
    { idempotencyKey, sourceIp }: { idempotencyKey?: string; sourceIp?: string } = {},
  ): Promise<QaDefectRetestResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    const defect = await this.prisma.qaDefect.findFirst({
      where: { id: defectId, deletedAt: null },
    });
    if (!defect) throw new NotFoundException('QA defect not found');
    const product = await this.products.requireProductAccess(
      user,
      defect.productId,
      'product.update',
    );
    if (dto.testResultId) {
      const testResult = await this.prisma.qaTestResult.findFirst({
        where: {
          id: dto.testResultId,
          deletedAt: null,
          run: {
            taskId: defect.taskId ?? undefined,
            plan: {
              productId: defect.productId,
              projectId: defect.projectId,
            },
          },
        },
        select: { id: true },
      });
      if (!testResult) {
        throw new BadRequestException(
          'testResultId must belong to this defect product/project/task',
        );
      }
    }
    const requestHash = requestHashOf([
      defectId,
      dto.testResultId ?? null,
      dto.outcome,
      dto.notes ?? null,
      dto.evidenceRefs ?? [],
    ]);
    const replay = (key: string) =>
      replayStored<QaDefectRetestResponseDto>(
        this.prisma,
        user.userId,
        'POST /qa/defects/{id}/retest',
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }

    let retest: QaDefectRetest;
    try {
      retest = await this.prisma.$transaction(async (tx) => {
        const created = await tx.qaDefectRetest.create({
          data: {
            defectId,
            testResultId: dto.testResultId ?? null,
            outcome: dto.outcome,
            notes: dto.notes ?? null,
            evidenceRefs: dto.evidenceRefs ?? [],
            retestedBy: user.userId,
            createdBy: user.userId,
          },
        });
        await tx.qaDefect.update({
          where: { id: defectId },
          data: {
            status:
              dto.outcome === QaRetestOutcome.PASS
                ? QaDefectStatus.RESOLVED
                : QaDefectStatus.RETEST,
          },
        });
        await tx.activityEvent.create({
          data: {
            orgId: product.orgId,
            entityType: 'qa_defect_retest',
            entityId: created.id,
            actorId: user.userId,
            eventType: 'qa.defect_retested',
            afterJson: toRetest(created) as unknown as Prisma.InputJsonObject,
          },
        });
        if (idempotencyKey) {
          await storeResponse(
            tx,
            user.userId,
            'POST /qa/defects/{id}/retest',
            idempotencyKey,
            requestHash,
            toRetest(created),
          );
        }
        return created;
      });
    } catch (error) {
      if (idempotencyKey && lostRace(error)) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }
      this.throwDuplicate(error, 'qa_retest_already_exists');
    }

    const response = toRetest(retest);
    await this.audit(
      user,
      'QA_DEFECT_RETEST_CREATED',
      'qa_defect_retests',
      retest.id,
      { ...response },
      sourceIp,
    );
    return response;
  }

  async createQualityApproval(
    user: AuthenticatedUser,
    dto: CreateQaQualityApprovalDto,
    { idempotencyKey, sourceIp }: { idempotencyKey?: string; sourceIp?: string } = {},
  ): Promise<QaQualityApprovalResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    const product = await this.products.requireProductAccess(
      user,
      dto.productId,
      'product.update',
    );
    await this.assertTask(product.orgId, null, dto.taskId);
    const requestHash = requestHashOf([
      dto.productId,
      dto.taskId,
      dto.recommendation,
      dto.decision,
      dto.evidenceJson,
    ]);
    const replay = (key: string) =>
      replayStored<QaQualityApprovalResponseDto>(
        this.prisma,
        user.userId,
        'POST /qa/quality-approvals',
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }
    let approval: QaQualityApproval;
    try {
      approval = await this.prisma.$transaction(async (tx) => {
        const created = await tx.qaQualityApproval.create({
          data: {
            productId: dto.productId,
            taskId: dto.taskId,
            recommendation: dto.recommendation,
            decision: dto.decision,
            evidenceJson: dto.evidenceJson as Prisma.InputJsonObject,
            createdBy: user.userId,
          },
        });
        await tx.activityEvent.create({
          data: {
            orgId: product.orgId,
            entityType: 'qa_quality_approval',
            entityId: created.id,
            actorId: user.userId,
            eventType: 'qa.quality_approval_created',
            afterJson: toApproval(created) as unknown as Prisma.InputJsonObject,
          },
        });
        if (idempotencyKey) {
          await storeResponse(
            tx,
            user.userId,
            'POST /qa/quality-approvals',
            idempotencyKey,
            requestHash,
            toApproval(created),
          );
        }
        return created;
      });
    } catch (error) {
      if (idempotencyKey && lostRace(error)) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }
      this.throwDuplicate(error, 'qa_quality_approval_failed');
    }

    const response = toApproval(approval);
    await this.eventBus.emit({
      eventName: 'qa.completed',
      recordId: approval.id,
      actorId: user.userId,
      timestamp: new Date().toISOString(),
      correlationId: randomUUID(),
      idempotencyKey: randomUUID(),
      orgId: product.orgId,
      schemaVersion: '1',
      payload: {
        taskId: approval.taskId,
        status: approval.recommendation,
        decision: approval.decision,
        evidence: approval.evidenceJson,
      },
    });
    await this.audit(
      user,
      'QA_QUALITY_APPROVAL_CREATED',
      'qa_quality_approvals',
      approval.id,
      { ...response },
      sourceIp,
    );
    return response;
  }

  private async plan(id: string): Promise<QaTestPlan> {
    const plan = await this.prisma.qaTestPlan.findFirst({
      where: { id, deletedAt: null },
    });
    if (!plan) throw new NotFoundException('QA test plan not found');
    return plan;
  }

  private async assertProject(orgId: string, projectId: string): Promise<void> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, orgId, deletedAt: null },
      select: { id: true },
    });
    if (!project) {
      throw new BadRequestException(
        'projectId must refer to a project in this organization',
      );
    }
  }

  private async assertTask(
    orgId: string,
    projectId: string | null,
    taskId: string,
  ): Promise<void> {
    const task = await this.prisma.task.findFirst({
      where: {
        id: taskId,
        orgId,
        ...(projectId ? { projectId } : {}),
        deletedAt: null,
      },
      select: { id: true },
    });
    if (!task) {
      throw new BadRequestException(
        'taskId must refer to an active canonical task in this scope',
      );
    }
  }

  private async assertActiveUser(userId: string): Promise<void> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { id: true, status: true },
    });
    if (!user || user.status !== UserStatus.ACTIVE) {
      throw new BadRequestException('userId must refer to an active user');
    }
  }

  private assertDateRange(start: Date | null, end: Date | null, label: string): void {
    if (start && end && start.getTime() > end.getTime()) {
      throw new BadRequestException(`${label} start must be before end`);
    }
  }

  private throwDuplicate(error: unknown, code: string): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ConflictException({
        error: code,
        message: 'A QA record with the same unique reference already exists',
      });
    }
    throw error;
  }

  private async audit(
    user: AuthenticatedUser,
    actionType: string,
    affectedEntity: string,
    recordId: string,
    newValue: Record<string, unknown>,
    sourceIp?: string,
    previousValue: Record<string, unknown> | null = null,
  ): Promise<void> {
    try {
      await this.auditWriter.write({
        actorId: user.userId,
        actionType,
        affectedEntity,
        affectedRecordId: recordId,
        previousValue,
        newValue,
        sourceIp,
        sessionId: user.sessionId,
        result: 'SUCCESS',
        correlationId: randomUUID(),
      });
    } catch (error) {
      this.logger.error(
        `Audit write failed (${actionType} ${recordId})`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
