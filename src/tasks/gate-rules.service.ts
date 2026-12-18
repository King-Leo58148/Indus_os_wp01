import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { IAuditWriter } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import {
  GateRuleResponseDto,
  GateRulesResponseDto,
  ReplaceGateRulesDto,
} from './dto/gate-rules.dto';
import { defaultGate, fromRule } from './gates.service';

/** Reads and replaces a project's gate rules (document 03: /projects/{id}/gate-rules). */
@Injectable()
export class GateRulesService {
  private readonly logger = new Logger(GateRulesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
  ) {}

  /** Needs gate_rule.read. One entry per task type of the organisation. */
  async list(user: AuthenticatedUser, projectId: string): Promise<GateRulesResponseDto> {
    const project = await this.project(projectId);
    await this.access.assertCan(user, projectId, 'gate_rule.read');
    return { data: await this.effective(this.prisma, project) };
  }

  /**
   * Needs gate_rule.manage (admin and manager; matrix section 3, not project
   * admins: OQ-1). Replaces every rule of the project in one transaction.
   */
  async replace(
    user: AuthenticatedUser,
    projectId: string,
    dto: ReplaceGateRulesDto,
    { sourceIp }: { sourceIp?: string } = {},
  ): Promise<GateRulesResponseDto> {
    const project = await this.project(projectId);
    await this.access.assertCan(user, projectId, 'gate_rule.manage');
    await this.validate(project, dto);

    const { before, after } = await this.prisma.$transaction(async (tx) => {
      const before = await tx.gateRule.findMany({ where: { projectId } });
      await tx.gateRule.deleteMany({ where: { projectId } });
      if (dto.rules.length > 0) {
        await tx.gateRule.createMany({
          data: dto.rules.map((rule) => ({
            projectId,
            taskTypeId: rule.taskTypeId,
            requiresQa: rule.requiresQa,
            requiresReview: rule.requiresReview,
            requiresApproval: rule.requiresApproval,
            approverUserId: rule.approverUserId ?? null,
            approverRole: rule.approverRole ?? null,
          })),
        });
      }
      const after = await this.effective(tx, project);
      await tx.activityEvent.create({
        data: {
          orgId: project.orgId,
          entityType: 'project',
          entityId: projectId,
          actorId: user.userId,
          eventType: 'project.gate_rules_replaced',
          beforeJson: { rules: before.map(snapshot) },
          afterJson: {
            rules: dto.rules.map((r) => ({ ...r })),
          } as Prisma.InputJsonObject,
        },
      });
      return { before, after };
    });

    try {
      await this.auditWriter.write({
        actorId: user.userId,
        actionType: 'GATE_RULES_REPLACED',
        affectedEntity: 'projects',
        affectedRecordId: projectId,
        previousValue: { rules: before.map(snapshot) },
        newValue: { rules: dto.rules.map((r) => ({ ...r })) },
        sourceIp,
        sessionId: user.sessionId,
        result: 'SUCCESS',
        correlationId: randomUUID(),
      });
    } catch (err) {
      this.logger.error(
        `Audit write failed for gate rules of project ${projectId}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
    return { data: after };
  }

  private async project(id: string) {
    const project = await this.prisma.project.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, orgId: true },
    });
    if (!project) throw new NotFoundException('Project not found');
    return project;
  }

  private async validate(
    project: { id: string; orgId: string },
    dto: ReplaceGateRulesDto,
  ) {
    const typeIds = dto.rules.map((rule) => rule.taskTypeId);
    if (new Set(typeIds).size !== typeIds.length) {
      throw new BadRequestException('Each task type may have only one rule');
    }
    const types = await this.prisma.taskType.count({
      where: { id: { in: typeIds }, orgId: project.orgId },
    });
    if (types !== typeIds.length) {
      throw new BadRequestException(
        "taskTypeId must be one of the organisation's task types",
      );
    }
    for (const rule of dto.rules) {
      if (rule.approverUserId && rule.approverRole) {
        throw new BadRequestException('Give approverUserId or approverRole, not both');
      }
      if (rule.approverUserId) {
        const block = await this.access.assignmentBlock(rule.approverUserId, project.id);
        if (block === 'NOT_MEMBER') {
          throw new BadRequestException('approverUserId must be a member of the project');
        }
        if (block === 'VIEWER') {
          throw new BadRequestException('approverUserId cannot be a viewer');
        }
      }
      if (rule.approverRole) {
        const role = await this.prisma.role.findFirst({
          where: { name: rule.approverRole, deletedAt: null },
          select: { id: true },
        });
        if (!role) throw new BadRequestException('approverRole must be an existing role');
      }
    }
  }

  private async effective(
    db: PrismaService | Prisma.TransactionClient,
    project: { id: string; orgId: string },
  ): Promise<GateRuleResponseDto[]> {
    const [types, rules] = await Promise.all([
      db.taskType.findMany({ where: { orgId: project.orgId }, orderBy: { code: 'asc' } }),
      db.gateRule.findMany({ where: { projectId: project.id } }),
    ]);
    const byType = new Map(rules.map((rule) => [rule.taskTypeId, rule]));
    return types.map((type) => {
      const rule = byType.get(type.id);
      const gate = rule ? fromRule(rule) : defaultGate(type.code);
      return {
        taskTypeId: type.id,
        taskTypeCode: type.code,
        taskTypeName: type.name,
        ...gate,
      };
    });
  }
}

const snapshot = (rule: {
  taskTypeId: string;
  requiresQa: boolean;
  requiresReview: boolean;
  requiresApproval: boolean;
  approverUserId: string | null;
  approverRole: string | null;
}) => ({
  taskTypeId: rule.taskTypeId,
  requiresQa: rule.requiresQa,
  requiresReview: rule.requiresReview,
  requiresApproval: rule.requiresApproval,
  approverUserId: rule.approverUserId,
  approverRole: rule.approverRole,
});
