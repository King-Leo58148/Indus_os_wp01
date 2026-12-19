import { ConflictException } from '@nestjs/common';
import {
  DeploymentStatus,
  QaApprovalDecision,
  QaResultStatus,
  ReleaseStatus,
} from '@prisma/client';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { ReleasesService } from './releases.service';

const now = new Date('2026-12-19T10:00:00Z');
const product = {
  id: '39b48dd1-0911-45b7-8fd1-1f12a95dbe21',
  orgId: 'org-1',
  division: 'Engineering',
};
const release = {
  id: 'b0783d67-e879-45b6-b767-726951c7cc0d',
  productId: product.id,
  version: '1.1.0',
  notes: 'Core release',
  status: ReleaseStatus.DRAFT,
  createdBy: 'user-1',
  createdAt: now,
  updatedAt: now,
  deletedAt: null,
};
const taskId = '7594fced-e897-420f-aec1-09606e3a5128';
const defectId = '55baec5f-e3d4-4565-a39c-8ec107f16fc9';
const resultId = '10fc8c98-ee98-446f-94e7-d87143a9ca8e';
const approvalId = '15938326-9609-46e6-86fc-f77f8814e1dd';
const releaseTask = {
  releaseId: release.id,
  taskId,
  createdBy: 'user-1',
  createdAt: now,
};
const releaseDefect = {
  releaseId: release.id,
  defectId,
  createdBy: 'user-1',
  createdAt: now,
};
const releaseEvidence = {
  id: '00c54fb7-16f8-47a3-a59b-8e2e5ed04129',
  releaseId: release.id,
  testResultId: resultId,
  evidenceKey: 'qa/evidence.png',
  createdBy: 'user-1',
  createdAt: now,
};
const releaseApproval = {
  releaseId: release.id,
  qualityApprovalId: approvalId,
  createdBy: 'user-1',
  createdAt: now,
};
const deployment = {
  id: '48e0b6b9-1b7d-4dcd-9c2d-e0629bd3c78c',
  releaseId: release.id,
  environment: 'staging',
  status: DeploymentStatus.DEPLOYED,
  deployedAt: now,
  deployedBy: 'user-1',
  createdBy: 'user-1',
  createdAt: now,
  updatedAt: now,
};
const rollback = {
  id: '2a16b793-ae7d-4fd6-bf83-a11e46f0b639',
  deploymentId: deployment.id,
  reason: 'Regression found',
  rolledBackAt: now,
  rolledBackBy: 'user-1',
  createdBy: 'user-1',
  createdAt: now,
};
const user = {
  userId: 'user-1',
  sessionId: 'session-1',
  permissions: ['product.read', 'product.update'],
  scopeDivisions: ['Engineering'],
} as AuthenticatedUser;

function setup() {
  const tx = {
    release: {
      create: jest.fn().mockResolvedValue(release),
      update: jest.fn().mockResolvedValue({ ...release, status: ReleaseStatus.READY }),
    },
    releaseTask: { create: jest.fn().mockResolvedValue(releaseTask) },
    releaseDefect: { create: jest.fn().mockResolvedValue(releaseDefect) },
    releaseEvidence: {
      create: jest.fn().mockResolvedValue(releaseEvidence),
    },
    releaseApproval: {
      create: jest.fn().mockResolvedValue(releaseApproval),
    },
    deployment: {
      create: jest.fn().mockResolvedValue(deployment),
      update: jest.fn(),
    },
    deploymentRollback: {
      create: jest.fn().mockResolvedValue(rollback),
    },
    activityEvent: { create: jest.fn() },
    idempotencyKey: { create: jest.fn() },
  };
  const prisma = {
    release: {
      findMany: jest.fn().mockResolvedValue([release]),
      findFirst: jest.fn().mockResolvedValue(release),
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        ...release,
        tasks: [{ taskId }],
        evidence: [
          {
            testResultId: resultId,
            evidenceKey: 'qa/evidence.png',
          },
        ],
        approvals: [
          {
            qualityApproval: {
              taskId,
              decision: QaApprovalDecision.APPROVED,
            },
          },
        ],
      }),
    },
    task: { findFirst: jest.fn().mockResolvedValue({ id: taskId }) },
    qaDefect: { findFirst: jest.fn().mockResolvedValue({ id: defectId }) },
    qaTestResult: {
      findFirst: jest.fn().mockResolvedValue({
        id: resultId,
        run: { taskId },
      }),
      findMany: jest.fn().mockResolvedValue([
        {
          id: resultId,
          status: QaResultStatus.PASS,
          run: { taskId },
          evidence: [{ storageKey: 'qa/evidence.png' }],
        },
      ]),
    },
    qaTestEvidence: {
      findFirst: jest.fn().mockResolvedValue({ id: 'evidence-1' }),
    },
    qaQualityApproval: {
      findFirst: jest.fn().mockResolvedValue({
        id: approvalId,
        taskId,
        decision: QaApprovalDecision.APPROVED,
      }),
    },
    releaseTask: {
      findFirst: jest.fn().mockResolvedValue({ taskId }),
    },
    deployment: {
      findFirst: jest.fn().mockResolvedValue({
        ...deployment,
        release: { id: release.id, productId: product.id },
      }),
    },
    idempotencyKey: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
  };
  const products = {
    requireProductAccess: jest.fn().mockResolvedValue(product),
  };
  const audit = { write: jest.fn() };
  const service = new ReleasesService(prisma as never, products as never, audit);
  return { service, prisma, tx, products, audit };
}

describe('ReleasesService', () => {
  it('creates a release with a scoped product and audit trail', async () => {
    const { service, tx, audit } = setup();

    const response = await service.create(
      user,
      {
        productId: product.id,
        version: '1.1.0',
        notes: 'Core release',
      },
      { idempotencyKey: 'create-release-1' },
    );

    expect(tx.release.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        productId: product.id,
        version: '1.1.0',
        status: ReleaseStatus.DRAFT,
      }),
    });
    expect(tx.idempotencyKey.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        endpoint: 'POST /releases',
        key: 'create-release-1',
      }),
    });
    expect(response).toMatchObject({
      version: '1.1.0',
      status: ReleaseStatus.DRAFT,
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'RELEASE_CREATED' }),
    );
  });

  it('adds canonical task, defect, passing evidence and approved QA approval', async () => {
    const { service, prisma, tx, audit } = setup();

    await service.addTask(user, release.id, { taskId });
    await service.addDefect(user, release.id, { defectId });
    await service.addEvidence(user, release.id, {
      testResultId: resultId,
      evidenceKey: 'qa/evidence.png',
    });
    await service.addApproval(user, release.id, {
      qualityApprovalId: approvalId,
    });

    expect(prisma.task.findFirst).toHaveBeenCalledWith({
      where: { id: taskId, orgId: product.orgId, deletedAt: null },
      select: { id: true },
    });
    expect(tx.releaseTask.create).toHaveBeenCalled();
    expect(tx.releaseDefect.create).toHaveBeenCalled();
    expect(tx.releaseEvidence.create).toHaveBeenCalled();
    expect(tx.releaseApproval.create).toHaveBeenCalled();
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'RELEASE_APPROVAL_ADDED' }),
    );
  });

  it('marks a release ready only after task approval and passing evidence', async () => {
    const { service, tx, audit } = setup();

    const result = await service.markReady(user, release.id);

    expect(tx.release.update).toHaveBeenCalledWith({
      where: { id: release.id },
      data: { status: ReleaseStatus.READY },
    });
    expect(result.status).toBe(ReleaseStatus.READY);
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'RELEASE_MARKED_READY' }),
    );
  });

  it('rejects readiness when a task lacks approved QA evidence', async () => {
    const { service, prisma } = setup();
    prisma.qaTestResult.findMany.mockResolvedValue([]);

    await expect(service.markReady(user, release.id)).rejects.toThrow(ConflictException);
  });

  it('records deployment and rollback without changing canonical task state', async () => {
    const { service, prisma, tx, audit } = setup();
    prisma.release.findFirst.mockResolvedValue({
      ...release,
      status: ReleaseStatus.READY,
    });
    tx.release.update.mockResolvedValue({
      ...release,
      status: ReleaseStatus.DEPLOYED,
    });

    const deploymentResult = await service.createDeployment(user, release.id, {
      environment: 'staging',
    });
    const rollbackResult = await service.rollback(user, deployment.id, {
      reason: 'Regression found',
    });

    expect(tx.deployment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        releaseId: release.id,
        environment: 'staging',
        status: DeploymentStatus.DEPLOYED,
        deployedBy: user.userId,
      }),
    });
    expect(tx.deploymentRollback.create).toHaveBeenCalled();
    expect(tx.deployment.update).toHaveBeenCalledWith({
      where: { id: deployment.id },
      data: { status: DeploymentStatus.ROLLED_BACK },
    });
    expect(deploymentResult.status).toBe(DeploymentStatus.DEPLOYED);
    expect(rollbackResult.reason).toBe('Regression found');
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'DEPLOYMENT_ROLLBACK_CREATED' }),
    );
  });
});
