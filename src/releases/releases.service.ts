import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  Deployment,
  DeploymentRollback,
  DeploymentStatus,
  Prisma,
  QaApprovalDecision,
  QaResultStatus,
  Release,
  ReleaseApproval,
  ReleaseDefect,
  ReleaseEvidence,
  ReleaseStatus,
  ReleaseTask,
} from '@prisma/client';
import { randomUUID } from 'crypto';
import { IAuditWriter } from '../contracts/interfaces';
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

const toRelease = (release: Release): ReleaseResponseDto => ({
  id: release.id,
  productId: release.productId,
  version: release.version,
  notes: release.notes,
  status: release.status,
  createdBy: release.createdBy,
  createdAt: release.createdAt.toISOString(),
  updatedAt: release.updatedAt.toISOString(),
});

const toReleaseTask = (item: ReleaseTask): ReleaseTaskResponseDto => ({
  releaseId: item.releaseId,
  taskId: item.taskId,
  createdBy: item.createdBy,
  createdAt: item.createdAt.toISOString(),
});

const toReleaseDefect = (item: ReleaseDefect): ReleaseDefectResponseDto => ({
  releaseId: item.releaseId,
  defectId: item.defectId,
  createdBy: item.createdBy,
  createdAt: item.createdAt.toISOString(),
});

const toReleaseEvidence = (item: ReleaseEvidence): ReleaseEvidenceResponseDto => ({
  id: item.id,
  releaseId: item.releaseId,
  testResultId: item.testResultId,
  evidenceKey: item.evidenceKey,
  createdBy: item.createdBy,
  createdAt: item.createdAt.toISOString(),
});

const toReleaseApproval = (item: ReleaseApproval): ReleaseApprovalResponseDto => ({
  releaseId: item.releaseId,
  qualityApprovalId: item.qualityApprovalId,
  createdBy: item.createdBy,
  createdAt: item.createdAt.toISOString(),
});

const toDeployment = (deployment: Deployment): DeploymentResponseDto => ({
  id: deployment.id,
  releaseId: deployment.releaseId,
  environment: deployment.environment,
  status: deployment.status,
  deployedAt: deployment.deployedAt?.toISOString() ?? null,
  deployedBy: deployment.deployedBy,
  createdBy: deployment.createdBy,
  createdAt: deployment.createdAt.toISOString(),
  updatedAt: deployment.updatedAt.toISOString(),
});

const toRollback = (rollback: DeploymentRollback): DeploymentRollbackResponseDto => ({
  id: rollback.id,
  deploymentId: rollback.deploymentId,
  reason: rollback.reason,
  rolledBackAt: rollback.rolledBackAt.toISOString(),
  rolledBackBy: rollback.rolledBackBy,
  createdBy: rollback.createdBy,
  createdAt: rollback.createdAt.toISOString(),
});

@Injectable()
export class ReleasesService {
  private readonly logger = new Logger(ReleasesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly products: ProductsService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
  ) {}

  async list(
    user: AuthenticatedUser,
    query: ListReleasesQueryDto,
  ): Promise<ReleaseListDto> {
    await this.products.requireProductAccess(user, query.productId, 'product.read');
    const releases = await this.prisma.release.findMany({
      where: { productId: query.productId, deletedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return { data: releases.map(toRelease) };
  }

  async create(
    user: AuthenticatedUser,
    dto: CreateReleaseDto,
    { idempotencyKey, sourceIp }: { idempotencyKey?: string; sourceIp?: string } = {},
  ): Promise<ReleaseResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    const product = await this.products.requireProductAccess(
      user,
      dto.productId,
      'product.update',
    );
    const requestHash = requestHashOf([dto.productId, dto.version, dto.notes]);
    const replay = (key: string) =>
      replayStored<ReleaseResponseDto>(
        this.prisma,
        user.userId,
        'POST /releases',
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }
    let release: Release;
    try {
      release = await this.prisma.$transaction(async (tx) => {
        const created = await tx.release.create({
          data: {
            productId: dto.productId,
            version: dto.version,
            notes: dto.notes,
            status: ReleaseStatus.DRAFT,
            createdBy: user.userId,
          },
        });
        await tx.activityEvent.create({
          data: {
            orgId: product.orgId,
            entityType: 'release',
            entityId: created.id,
            actorId: user.userId,
            eventType: 'release.created',
            afterJson: toRelease(created) as unknown as Prisma.InputJsonObject,
          },
        });
        if (idempotencyKey) {
          await storeResponse(
            tx,
            user.userId,
            'POST /releases',
            idempotencyKey,
            requestHash,
            toRelease(created),
          );
        }
        return created;
      });
    } catch (error) {
      if (idempotencyKey && lostRace(error)) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }
      this.throwDuplicate(error, 'release_version_taken');
    }

    const response = toRelease(release);
    await this.audit(
      user,
      'RELEASE_CREATED',
      'releases',
      release.id,
      { ...response },
      sourceIp,
    );
    return response;
  }

  async addTask(
    user: AuthenticatedUser,
    releaseId: string,
    dto: AddReleaseTaskDto,
    { idempotencyKey, sourceIp }: { idempotencyKey?: string; sourceIp?: string } = {},
  ): Promise<ReleaseTaskResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    const { product } = await this.accessibleRelease(user, releaseId, 'product.update');
    await this.assertTask(product.orgId, dto.taskId);
    const requestHash = requestHashOf([releaseId, dto.taskId]);
    const replay = (key: string) =>
      replayStored<ReleaseTaskResponseDto>(
        this.prisma,
        user.userId,
        'POST /releases/{id}/tasks',
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }
    let item: ReleaseTask;
    try {
      item = await this.prisma.$transaction(async (tx) => {
        const created = await tx.releaseTask.create({
          data: {
            releaseId,
            taskId: dto.taskId,
            createdBy: user.userId,
          },
        });
        await tx.activityEvent.create({
          data: {
            orgId: product.orgId,
            entityType: 'release_task',
            entityId: releaseId,
            actorId: user.userId,
            eventType: 'release.task_added',
            afterJson: toReleaseTask(created) as unknown as Prisma.InputJsonObject,
          },
        });
        if (idempotencyKey) {
          await storeResponse(
            tx,
            user.userId,
            'POST /releases/{id}/tasks',
            idempotencyKey,
            requestHash,
            toReleaseTask(created),
          );
        }
        return created;
      });
    } catch (error) {
      if (idempotencyKey && lostRace(error)) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }
      this.throwDuplicate(error, 'release_task_already_added');
    }

    const response = toReleaseTask(item);
    await this.audit(
      user,
      'RELEASE_TASK_ADDED',
      'release_tasks',
      releaseId,
      { ...response },
      sourceIp,
    );
    return response;
  }

  async addDefect(
    user: AuthenticatedUser,
    releaseId: string,
    dto: AddReleaseDefectDto,
    { idempotencyKey, sourceIp }: { idempotencyKey?: string; sourceIp?: string } = {},
  ): Promise<ReleaseDefectResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    const { release, product } = await this.accessibleRelease(
      user,
      releaseId,
      'product.update',
    );
    const defect = await this.prisma.qaDefect.findFirst({
      where: { id: dto.defectId, productId: release.productId, deletedAt: null },
      select: { id: true },
    });
    if (!defect) {
      throw new BadRequestException(
        'defectId must refer to a defect for this release product',
      );
    }
    const requestHash = requestHashOf([releaseId, dto.defectId]);
    const replay = (key: string) =>
      replayStored<ReleaseDefectResponseDto>(
        this.prisma,
        user.userId,
        'POST /releases/{id}/defects',
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }

    let item: ReleaseDefect;
    try {
      item = await this.prisma.$transaction(async (tx) => {
        const created = await tx.releaseDefect.create({
          data: {
            releaseId,
            defectId: dto.defectId,
            createdBy: user.userId,
          },
        });
        await tx.activityEvent.create({
          data: {
            orgId: product.orgId,
            entityType: 'release_defect',
            entityId: releaseId,
            actorId: user.userId,
            eventType: 'release.defect_added',
            afterJson: toReleaseDefect(created) as unknown as Prisma.InputJsonObject,
          },
        });
        if (idempotencyKey) {
          await storeResponse(
            tx,
            user.userId,
            'POST /releases/{id}/defects',
            idempotencyKey,
            requestHash,
            toReleaseDefect(created),
          );
        }
        return created;
      });
    } catch (error) {
      if (idempotencyKey && lostRace(error)) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }
      this.throwDuplicate(error, 'release_defect_already_added');
    }

    const response = toReleaseDefect(item);
    await this.audit(
      user,
      'RELEASE_DEFECT_ADDED',
      'release_defects',
      releaseId,
      { ...response },
      sourceIp,
    );
    return response;
  }

  async addEvidence(
    user: AuthenticatedUser,
    releaseId: string,
    dto: AddReleaseEvidenceDto,
    { idempotencyKey, sourceIp }: { idempotencyKey?: string; sourceIp?: string } = {},
  ): Promise<ReleaseEvidenceResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    const { release, product } = await this.accessibleRelease(
      user,
      releaseId,
      'product.update',
    );
    const testResult = await this.prisma.qaTestResult.findFirst({
      where: {
        id: dto.testResultId,
        status: QaResultStatus.PASS,
        deletedAt: null,
        run: { plan: { productId: release.productId } },
      },
      include: { run: { select: { taskId: true } } },
    });
    if (!testResult) {
      throw new BadRequestException(
        'testResultId must be a passing result for this release product',
      );
    }
    const includedTask = await this.prisma.releaseTask.findFirst({
      where: { releaseId, taskId: testResult.run.taskId },
      select: { taskId: true },
    });
    if (!includedTask) {
      throw new BadRequestException(
        'testResultId must belong to a task included in this release',
      );
    }
    const evidence = await this.prisma.qaTestEvidence.findFirst({
      where: {
        resultId: dto.testResultId,
        storageKey: dto.evidenceKey,
        deletedAt: null,
      },
      select: { id: true },
    });
    if (!evidence) {
      throw new BadRequestException(
        'evidenceKey must refer to evidence attached to this test result',
      );
    }
    const requestHash = requestHashOf([releaseId, dto.testResultId, dto.evidenceKey]);
    const replay = (key: string) =>
      replayStored<ReleaseEvidenceResponseDto>(
        this.prisma,
        user.userId,
        'POST /releases/{id}/evidence',
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }

    let item: ReleaseEvidence;
    try {
      item = await this.prisma.$transaction(async (tx) => {
        const created = await tx.releaseEvidence.create({
          data: {
            releaseId,
            testResultId: dto.testResultId,
            evidenceKey: dto.evidenceKey,
            createdBy: user.userId,
          },
        });
        await tx.activityEvent.create({
          data: {
            orgId: product.orgId,
            entityType: 'release_evidence',
            entityId: created.id,
            actorId: user.userId,
            eventType: 'release.evidence_added',
            afterJson: toReleaseEvidence(created) as unknown as Prisma.InputJsonObject,
          },
        });
        if (idempotencyKey) {
          await storeResponse(
            tx,
            user.userId,
            'POST /releases/{id}/evidence',
            idempotencyKey,
            requestHash,
            toReleaseEvidence(created),
          );
        }
        return created;
      });
    } catch (error) {
      if (idempotencyKey && lostRace(error)) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }
      this.throwDuplicate(error, 'release_evidence_already_added');
    }

    const response = toReleaseEvidence(item);
    await this.audit(
      user,
      'RELEASE_EVIDENCE_ADDED',
      'release_evidence',
      item.id,
      { ...response },
      sourceIp,
    );
    return response;
  }

  async addApproval(
    user: AuthenticatedUser,
    releaseId: string,
    dto: AddReleaseApprovalDto,
    { idempotencyKey, sourceIp }: { idempotencyKey?: string; sourceIp?: string } = {},
  ): Promise<ReleaseApprovalResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    const { release, product } = await this.accessibleRelease(
      user,
      releaseId,
      'product.update',
    );
    const approval = await this.prisma.qaQualityApproval.findFirst({
      where: {
        id: dto.qualityApprovalId,
        productId: release.productId,
        decision: QaApprovalDecision.APPROVED,
        deletedAt: null,
      },
      select: { id: true, taskId: true },
    });
    if (!approval) {
      throw new BadRequestException(
        'qualityApprovalId must be an approved QA approval for this release product',
      );
    }
    const includedTask = await this.prisma.releaseTask.findFirst({
      where: { releaseId, taskId: approval.taskId },
      select: { taskId: true },
    });
    if (!includedTask) {
      throw new BadRequestException(
        'qualityApprovalId must belong to a task included in this release',
      );
    }
    const requestHash = requestHashOf([releaseId, dto.qualityApprovalId]);
    const replay = (key: string) =>
      replayStored<ReleaseApprovalResponseDto>(
        this.prisma,
        user.userId,
        'POST /releases/{id}/approvals',
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }

    let item: ReleaseApproval;
    try {
      item = await this.prisma.$transaction(async (tx) => {
        const created = await tx.releaseApproval.create({
          data: {
            releaseId,
            qualityApprovalId: dto.qualityApprovalId,
            createdBy: user.userId,
          },
        });
        await tx.activityEvent.create({
          data: {
            orgId: product.orgId,
            entityType: 'release_approval',
            entityId: releaseId,
            actorId: user.userId,
            eventType: 'release.approval_added',
            afterJson: toReleaseApproval(created) as unknown as Prisma.InputJsonObject,
          },
        });
        if (idempotencyKey) {
          await storeResponse(
            tx,
            user.userId,
            'POST /releases/{id}/approvals',
            idempotencyKey,
            requestHash,
            toReleaseApproval(created),
          );
        }
        return created;
      });
    } catch (error) {
      if (idempotencyKey && lostRace(error)) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }
      this.throwDuplicate(error, 'release_approval_already_added');
    }

    const response = toReleaseApproval(item);
    await this.audit(
      user,
      'RELEASE_APPROVAL_ADDED',
      'release_approvals',
      releaseId,
      { ...response },
      sourceIp,
    );
    return response;
  }

  async markReady(
    user: AuthenticatedUser,
    releaseId: string,
    { idempotencyKey, sourceIp }: { idempotencyKey?: string; sourceIp?: string } = {},
  ): Promise<ReleaseResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    const { release, product } = await this.accessibleRelease(
      user,
      releaseId,
      'product.update',
    );
    if (release.status !== ReleaseStatus.DRAFT) {
      throw new ConflictException({
        error: 'release_not_draft',
        message: 'Only a draft release can be marked ready',
      });
    }
    const requestHash = requestHashOf([releaseId]);
    const replay = (key: string) =>
      replayStored<ReleaseResponseDto>(
        this.prisma,
        user.userId,
        'POST /releases/{id}/ready',
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }
    const releaseWithEvidence = await this.prisma.release.findUniqueOrThrow({
      where: { id: releaseId },
      include: {
        tasks: { select: { taskId: true } },
        evidence: { select: { testResultId: true, evidenceKey: true } },
        approvals: {
          include: {
            qualityApproval: {
              select: { taskId: true, decision: true },
            },
          },
        },
      },
    });
    if (releaseWithEvidence.tasks.length === 0) {
      throw new ConflictException({
        error: 'release_readiness_tasks_missing',
        message: 'A release needs at least one included task',
      });
    }
    const taskIds = releaseWithEvidence.tasks.map((item) => item.taskId);
    const approvedTaskIds = new Set(
      releaseWithEvidence.approvals
        .filter((item) => item.qualityApproval.decision === QaApprovalDecision.APPROVED)
        .map((item) => item.qualityApproval.taskId),
    );
    const missingApproval = taskIds.find((taskId) => !approvedTaskIds.has(taskId));
    if (missingApproval) {
      throw new ConflictException({
        error: 'release_readiness_approval_missing',
        message: `No approved QA approval exists for task ${missingApproval}`,
      });
    }

    const resultIds = releaseWithEvidence.evidence.map((item) => item.testResultId);
    const passingResults = await this.prisma.qaTestResult.findMany({
      where: {
        id: { in: resultIds },
        status: QaResultStatus.PASS,
        deletedAt: null,
      },
      include: {
        run: { select: { taskId: true } },
        evidence: {
          where: { deletedAt: null },
          select: { storageKey: true },
        },
      },
    });
    const evidenceByTask = new Map<string, Set<string>>();
    for (const result of passingResults) {
      const keys = evidenceByTask.get(result.run.taskId) ?? new Set<string>();
      for (const evidence of result.evidence) keys.add(evidence.storageKey);
      evidenceByTask.set(result.run.taskId, keys);
    }
    for (const evidence of releaseWithEvidence.evidence) {
      const result = passingResults.find((item) => item.id === evidence.testResultId);
      if (!result || !evidenceByTask.get(result.run.taskId)?.has(evidence.evidenceKey)) {
        throw new ConflictException({
          error: 'release_readiness_evidence_missing',
          message: 'Every release evidence reference must be passing QA evidence',
        });
      }
    }
    const missingEvidence = taskIds.find(
      (taskId) => (evidenceByTask.get(taskId)?.size ?? 0) === 0,
    );
    if (missingEvidence) {
      throw new ConflictException({
        error: 'release_readiness_evidence_missing',
        message: `No passing QA evidence exists for task ${missingEvidence}`,
      });
    }

    const ready = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.release.update({
        where: { id: releaseId },
        data: { status: ReleaseStatus.READY },
      });
      await tx.activityEvent.create({
        data: {
          orgId: product.orgId,
          entityType: 'release',
          entityId: releaseId,
          actorId: user.userId,
          eventType: 'release.ready',
          beforeJson: toRelease(release) as unknown as Prisma.InputJsonObject,
          afterJson: toRelease(updated) as unknown as Prisma.InputJsonObject,
        },
      });
      if (idempotencyKey) {
        await storeResponse(
          tx,
          user.userId,
          'POST /releases/{id}/ready',
          idempotencyKey,
          requestHash,
          toRelease(updated),
        );
      }
      return updated;
    });

    const response = toRelease(ready);
    await this.audit(
      user,
      'RELEASE_MARKED_READY',
      'releases',
      releaseId,
      { ...response },
      sourceIp,
      { ...toRelease(release) },
    );
    return response;
  }

  async createDeployment(
    user: AuthenticatedUser,
    releaseId: string,
    dto: CreateDeploymentDto,
    { idempotencyKey, sourceIp }: { idempotencyKey?: string; sourceIp?: string } = {},
  ): Promise<DeploymentResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    const { release, product } = await this.accessibleRelease(
      user,
      releaseId,
      'product.update',
    );
    if (release.status !== ReleaseStatus.READY) {
      throw new ConflictException({
        error: 'release_not_ready',
        message: 'Only a ready release can be deployed',
      });
    }
    const deployedAt = dto.deployedAt ? new Date(dto.deployedAt) : new Date();
    const requestHash = requestHashOf([
      releaseId,
      dto.environment,
      dto.deployedAt ?? null,
    ]);
    const replay = (key: string) =>
      replayStored<DeploymentResponseDto>(
        this.prisma,
        user.userId,
        'POST /releases/{id}/deployments',
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }
    let deployment: Deployment;
    try {
      deployment = await this.prisma.$transaction(async (tx) => {
        const created = await tx.deployment.create({
          data: {
            releaseId,
            environment: dto.environment,
            status: DeploymentStatus.DEPLOYED,
            deployedAt,
            deployedBy: user.userId,
            createdBy: user.userId,
          },
        });
        await tx.release.update({
          where: { id: releaseId },
          data: { status: ReleaseStatus.DEPLOYED },
        });
        await tx.activityEvent.create({
          data: {
            orgId: product.orgId,
            entityType: 'deployment',
            entityId: created.id,
            actorId: user.userId,
            eventType: 'release.deployed',
            afterJson: toDeployment(created) as unknown as Prisma.InputJsonObject,
          },
        });
        if (idempotencyKey) {
          await storeResponse(
            tx,
            user.userId,
            'POST /releases/{id}/deployments',
            idempotencyKey,
            requestHash,
            toDeployment(created),
          );
        }
        return created;
      });
    } catch (error) {
      if (idempotencyKey && lostRace(error)) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }
      this.throwDuplicate(error, 'deployment_create_failed');
    }

    const response = toDeployment(deployment);
    await this.audit(
      user,
      'DEPLOYMENT_CREATED',
      'deployments',
      deployment.id,
      { ...response },
      sourceIp,
    );
    return response;
  }

  async rollback(
    user: AuthenticatedUser,
    deploymentId: string,
    dto: CreateDeploymentRollbackDto,
    { idempotencyKey, sourceIp }: { idempotencyKey?: string; sourceIp?: string } = {},
  ): Promise<DeploymentRollbackResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    const deployment = await this.prisma.deployment.findFirst({
      where: { id: deploymentId },
      include: { release: { select: { id: true, productId: true } } },
    });
    if (!deployment) throw new NotFoundException('Deployment not found');
    const product = await this.products.requireProductAccess(
      user,
      deployment.release.productId,
      'product.update',
    );
    if (deployment.status !== DeploymentStatus.DEPLOYED) {
      throw new ConflictException({
        error: 'deployment_not_deployed',
        message: 'Only a deployed deployment can be rolled back',
      });
    }
    const requestHash = requestHashOf([deploymentId, dto.reason]);
    const replay = (key: string) =>
      replayStored<DeploymentRollbackResponseDto>(
        this.prisma,
        user.userId,
        'POST /releases/deployments/{id}/rollback',
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }

    let rollback: DeploymentRollback;
    try {
      rollback = await this.prisma.$transaction(async (tx) => {
        const created = await tx.deploymentRollback.create({
          data: {
            deploymentId,
            reason: dto.reason,
            rolledBackBy: user.userId,
            createdBy: user.userId,
          },
        });
        await tx.deployment.update({
          where: { id: deploymentId },
          data: { status: DeploymentStatus.ROLLED_BACK },
        });
        await tx.release.update({
          where: { id: deployment.releaseId },
          data: { status: ReleaseStatus.ROLLED_BACK },
        });
        await tx.activityEvent.create({
          data: {
            orgId: product.orgId,
            entityType: 'deployment_rollback',
            entityId: created.id,
            actorId: user.userId,
            eventType: 'release.rolled_back',
            afterJson: toRollback(created) as unknown as Prisma.InputJsonObject,
          },
        });
        if (idempotencyKey) {
          await storeResponse(
            tx,
            user.userId,
            'POST /releases/deployments/{id}/rollback',
            idempotencyKey,
            requestHash,
            toRollback(created),
          );
        }
        return created;
      });
    } catch (error) {
      if (idempotencyKey && lostRace(error)) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }
      this.throwDuplicate(error, 'deployment_already_rolled_back');
    }

    const response = toRollback(rollback);
    await this.audit(
      user,
      'DEPLOYMENT_ROLLBACK_CREATED',
      'deployment_rollbacks',
      rollback.id,
      { ...response },
      sourceIp,
    );
    return response;
  }

  private async accessibleRelease(
    user: AuthenticatedUser,
    releaseId: string,
    permission: 'product.read' | 'product.update',
  ): Promise<{ release: Release; product: { orgId: string } }> {
    const release = await this.prisma.release.findFirst({
      where: { id: releaseId, deletedAt: null },
    });
    if (!release) throw new NotFoundException('Release not found');
    const product = await this.products.requireProductAccess(
      user,
      release.productId,
      permission,
    );
    return { release, product };
  }

  private async assertTask(orgId: string, taskId: string): Promise<void> {
    const task = await this.prisma.task.findFirst({
      where: { id: taskId, orgId, deletedAt: null },
      select: { id: true },
    });
    if (!task) {
      throw new BadRequestException(
        'taskId must refer to an active canonical task in this organization',
      );
    }
  }

  private throwDuplicate(error: unknown, code: string): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ConflictException({
        error: code,
        message: 'A release record with the same reference already exists',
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
