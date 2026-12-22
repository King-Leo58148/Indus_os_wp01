import { BadRequestException } from '@nestjs/common';
import {
  QaApprovalDecision,
  QaDefectPriority,
  QaDefectSeverity,
  QaDefectStatus,
  QaPlanStatus,
  QaRecommendation,
  QaRetestOutcome,
  QaResultStatus,
  QaRunStatus,
  QaTestCase,
  QaTestPlan,
  QaTestRun,
  UserStatus,
} from '@prisma/client';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { QaService } from './qa.service';

const now = new Date('2026-12-19T10:00:00Z');
const product = {
  id: '39b48dd1-0911-45b7-8fd1-1f12a95dbe21',
  orgId: 'org-1',
  division: 'Engineering',
};
const plan = {
  id: '06bf0bf9-55f4-4414-a154-ff5d0f710a57',
  productId: product.id,
  projectId: '63165ed9-44a8-43f9-a734-f8a8e6931322',
  reference: 'QA-CORE',
  title: 'Core QA plan',
  scope: 'Core platform',
  objectives: 'Verify core behavior',
  environment: 'staging',
  entryCriteria: null,
  exitCriteria: null,
  scheduledStart: null,
  scheduledEnd: null,
  status: QaPlanStatus.DRAFT,
  createdBy: 'user-1',
  createdAt: now,
  updatedAt: now,
  deletedAt: null,
} as QaTestPlan;
const testCase = {
  id: 'f31e1712-3522-4727-a17e-7dd2b7e13045',
  planId: plan.id,
  reference: 'CORE-LOGIN',
  title: 'Login',
  objective: 'Verify login',
  preconditions: null,
  steps: [{ step: 1, action: 'Submit valid credentials' }],
  expectedResult: 'The user is signed in',
  createdBy: 'user-1',
  createdAt: now,
  updatedAt: now,
  deletedAt: null,
} as QaTestCase;
const run = {
  id: '57719090-6ef1-47e8-b52f-1bbf03fda28a',
  planId: plan.id,
  taskId: '7594fced-e897-420f-aec1-09606e3a5128',
  title: 'Core smoke run',
  environment: 'staging',
  status: QaRunStatus.PLANNED,
  startedAt: null,
  completedAt: null,
  createdBy: 'user-1',
  createdAt: now,
  updatedAt: now,
  deletedAt: null,
  plan: { productId: product.id, projectId: plan.projectId },
} as QaTestRun & { plan: { productId: string; projectId: string } };
const result = {
  id: '10fc8c98-ee98-446f-94e7-d87143a9ca8e',
  runId: run.id,
  caseId: testCase.id,
  status: QaResultStatus.PASS,
  actualResult: 'The user was signed in',
  testerId: 'user-1',
  completedAt: now,
  createdBy: 'user-1',
  createdAt: now,
  deletedAt: null,
  evidence: [],
};
const defect = {
  id: '55baec5f-e3d4-4565-a39c-8ec107f16fc9',
  productId: product.id,
  projectId: plan.projectId,
  taskId: run.taskId,
  testResultId: result.id,
  reference: 'BUG-LOGIN',
  title: 'Login fails',
  description: 'Valid login fails',
  reproduction: null,
  expectedActual: null,
  severity: QaDefectSeverity.CRITICAL,
  priority: QaDefectPriority.URGENT,
  status: QaDefectStatus.OPEN,
  assigneeId: null,
  fixVersion: null,
  createdBy: 'user-1',
  createdAt: now,
  updatedAt: now,
  deletedAt: null,
};
const retest = {
  id: 'eb9ba12f-6091-4eb4-9697-b31b2c2c2e80',
  defectId: defect.id,
  testResultId: result.id,
  outcome: QaRetestOutcome.PASS,
  notes: null,
  evidenceRefs: [],
  retestedBy: 'user-1',
  retestedAt: now,
  createdBy: 'user-1',
  createdAt: now,
};
const approval = {
  id: '15938326-9609-46e6-86fc-f77f8814e1dd',
  productId: product.id,
  taskId: run.taskId,
  recommendation: QaRecommendation.PASS,
  decision: QaApprovalDecision.APPROVED,
  evidenceJson: { testPlanId: plan.id },
  createdBy: 'user-1',
  createdAt: now,
  deletedAt: null,
};
const user = {
  userId: 'user-1',
  sessionId: 'session-1',
  permissions: ['product.read', 'product.update'],
  scopeDivisions: ['Engineering'],
} as AuthenticatedUser;

function setup() {
  const tx = {
    qaTestPlan: { create: jest.fn().mockResolvedValue(plan) },
    qaTestCase: { create: jest.fn().mockResolvedValue(testCase) },
    qaTestRun: { create: jest.fn().mockResolvedValue(run) },
    qaTestResult: {
      create: jest.fn().mockResolvedValue(result),
      findUniqueOrThrow: jest.fn().mockResolvedValue(result),
    },
    qaTestEvidence: { createMany: jest.fn() },
    qaDefect: {
      create: jest.fn().mockResolvedValue(defect),
      update: jest.fn(),
    },
    qaDefectRetest: { create: jest.fn().mockResolvedValue(retest) },
    qaQualityApproval: { create: jest.fn().mockResolvedValue(approval) },
    activityEvent: { create: jest.fn() },
    idempotencyKey: { create: jest.fn() },
  };
  const prisma = {
    qaTestPlan: {
      findMany: jest.fn().mockResolvedValue([plan]),
      findFirst: jest.fn().mockResolvedValue(plan),
    },
    qaTestCase: {
      findMany: jest.fn().mockResolvedValue([testCase]),
      findFirst: jest.fn().mockResolvedValue(testCase),
    },
    qaTestRun: {
      findMany: jest.fn().mockResolvedValue([run]),
      findFirst: jest.fn().mockResolvedValue(run),
    },
    qaTestResult: {
      findFirst: jest.fn().mockResolvedValue(result),
    },
    qaDefect: {
      findFirst: jest.fn().mockResolvedValue(defect),
    },
    project: {
      findFirst: jest.fn().mockResolvedValue({ id: plan.projectId }),
    },
    task: {
      findFirst: jest.fn().mockResolvedValue({ id: run.taskId }),
    },
    user: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'user-1',
        status: UserStatus.ACTIVE,
      }),
    },
    idempotencyKey: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
  };
  const products = {
    requireProductAccess: jest.fn().mockResolvedValue(product),
  };
  const audit = { write: jest.fn() };
  const eventBus = { emit: jest.fn() };
  const service = new QaService(prisma as never, products as never, audit, eventBus);
  return { service, prisma, tx, products, audit, eventBus };
}

describe('QaService', () => {
  it('creates a test plan against a canonical project', async () => {
    const { service, prisma, tx, audit } = setup();

    const result = await service.createPlan(
      user,
      {
        productId: product.id,
        projectId: plan.projectId,
        reference: plan.reference,
        title: plan.title,
        scope: plan.scope,
        objectives: plan.objectives,
        environment: plan.environment,
      },
      { idempotencyKey: 'create-plan-1' },
    );

    expect(prisma.project.findFirst).toHaveBeenCalledWith({
      where: { id: plan.projectId, orgId: product.orgId, deletedAt: null },
      select: { id: true },
    });
    expect(tx.qaTestPlan.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        productId: product.id,
        projectId: plan.projectId,
        status: QaPlanStatus.DRAFT,
      }),
    });
    expect(tx.idempotencyKey.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        endpoint: 'POST /qa/test-plans',
        key: 'create-plan-1',
      }),
    });
    expect(result).toMatchObject({
      reference: plan.reference,
      status: QaPlanStatus.DRAFT,
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'QA_TEST_PLAN_CREATED' }),
    );
  });

  it('creates a case and run, validating canonical task/project scope', async () => {
    const { service, prisma, tx, audit } = setup();

    const createdCase = await service.createCase(user, {
      planId: plan.id,
      reference: testCase.reference,
      title: testCase.title,
      objective: testCase.objective,
      steps: [{ step: 1, action: 'Submit valid credentials' }],
      expectedResult: testCase.expectedResult,
    });
    const createdRun = await service.createRun(user, {
      planId: plan.id,
      taskId: run.taskId,
      title: run.title,
      environment: run.environment,
    });

    expect(prisma.task.findFirst).toHaveBeenCalledWith({
      where: {
        id: run.taskId,
        orgId: product.orgId,
        projectId: plan.projectId,
        deletedAt: null,
      },
      select: { id: true },
    });
    expect(tx.qaTestCase.create).toHaveBeenCalled();
    expect(tx.qaTestRun.create).toHaveBeenCalled();
    expect(createdCase).toMatchObject({ reference: testCase.reference });
    expect(createdRun).toMatchObject({ taskId: run.taskId, status: QaRunStatus.PLANNED });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'QA_TEST_RUN_CREATED' }),
    );
  });

  it('records a result, evidence and publishes qa.completed without changing task state', async () => {
    const { service, prisma, tx, audit, eventBus } = setup();
    tx.qaTestResult.findUniqueOrThrow.mockResolvedValue({
      ...result,
      evidence: [
        {
          id: '7f3b492c-fb1d-4317-a604-2f9a56cc1313',
          resultId: result.id,
          storageKey: 'qa/evidence.png',
          originalName: 'evidence.png',
          mimeType: 'image/png',
          sizeBytes: 123,
          createdBy: 'user-1',
          createdAt: now,
          deletedAt: null,
        },
      ],
    });

    const response = await service.createResult(user, run.id, {
      caseId: testCase.id,
      status: QaResultStatus.PASS,
      actualResult: 'The user was signed in',
      testerId: 'user-1',
      evidence: [
        {
          storageKey: 'qa/evidence.png',
          originalName: 'evidence.png',
          mimeType: 'image/png',
          sizeBytes: 123,
        },
      ],
    });

    expect(prisma.qaTestCase.findFirst).toHaveBeenCalledWith({
      where: { id: testCase.id, planId: run.planId, deletedAt: null },
      select: { id: true },
    });
    expect(tx.qaTestEvidence.createMany).toHaveBeenCalled();
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventName: 'qa.completed',
        orgId: product.orgId,
        payload: expect.objectContaining({
          taskId: run.taskId,
          status: QaResultStatus.PASS,
          evidenceRefs: ['qa/evidence.png'],
        }),
      }),
    );
    expect(response.evidence).toHaveLength(1);
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'QA_TEST_RESULT_CREATED' }),
    );
  });

  it('rejects a case from another test plan', async () => {
    const { service, prisma, tx } = setup();
    prisma.qaTestCase.findFirst.mockResolvedValue(null);

    await expect(
      service.createResult(user, run.id, {
        caseId: testCase.id,
        status: QaResultStatus.FAIL,
        actualResult: 'Unexpected failure',
        testerId: 'user-1',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(tx.qaTestResult.create).not.toHaveBeenCalled();
  });

  it('creates a defect and records a passing retest as resolved', async () => {
    const { service, prisma, tx, audit } = setup();
    prisma.qaTestResult.findFirst.mockResolvedValue({ id: result.id });

    const createdDefect = await service.createDefect(user, {
      productId: product.id,
      projectId: plan.projectId,
      taskId: run.taskId,
      testResultId: result.id,
      reference: defect.reference,
      title: defect.title,
      description: defect.description,
      severity: QaDefectSeverity.CRITICAL,
      priority: QaDefectPriority.URGENT,
    });
    const createdRetest = await service.createDefectRetest(user, defect.id, {
      testResultId: result.id,
      outcome: QaRetestOutcome.PASS,
    });

    expect(tx.qaDefect.create).toHaveBeenCalled();
    expect(tx.qaDefectRetest.create).toHaveBeenCalled();
    expect(tx.qaDefect.update).toHaveBeenCalledWith({
      where: { id: defect.id },
      data: { status: QaDefectStatus.RESOLVED },
    });
    expect(createdDefect).toMatchObject({ reference: defect.reference });
    expect(createdRetest).toMatchObject({ outcome: QaRetestOutcome.PASS });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'QA_DEFECT_RETEST_CREATED' }),
    );
  });

  it('creates a quality approval and publishes the QA outcome', async () => {
    const { service, tx, audit, eventBus } = setup();

    const response = await service.createQualityApproval(user, {
      productId: product.id,
      taskId: run.taskId,
      recommendation: QaRecommendation.PASS,
      decision: QaApprovalDecision.APPROVED,
      evidenceJson: { testPlanId: plan.id },
    });

    expect(tx.qaQualityApproval.create).toHaveBeenCalled();
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventName: 'qa.completed',
        payload: expect.objectContaining({
          taskId: run.taskId,
          status: QaRecommendation.PASS,
          decision: QaApprovalDecision.APPROVED,
        }),
      }),
    );
    expect(response).toMatchObject({
      recommendation: QaRecommendation.PASS,
      decision: QaApprovalDecision.APPROVED,
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'QA_QUALITY_APPROVAL_CREATED' }),
    );
  });
});
