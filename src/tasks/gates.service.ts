import { Injectable } from '@nestjs/common';
import {
  GateRule,
  Prisma,
  ReviewStatus,
  ReviewType,
  TaskApprovalStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { conflict } from './task-concurrency';

type Db = PrismaService | Prisma.TransactionClient;

/** The gates a task needs, from its project's gate rule or the defaults. */
export interface EffectiveGate {
  requiresQa: boolean;
  requiresReview: boolean;
  requiresApproval: boolean;
  approverUserId: string | null;
  approverRole: string | null;
  /** True when the project has a gate rule for the type; false for the defaults. */
  configured: boolean;
}

/**
 * Task types that need QA when a project has no gate rule for them (the
 * technical lead, 18 Dec 2026: Feature, Bug and Release, not Task). Matched on
 * the task type's code, which the seed sets; a project changes this with a gate
 * rule, never by editing this list.
 */
export const DEFAULT_QA_TYPE_CODES: ReadonlySet<string> = new Set([
  'feature',
  'bug',
  'release',
]);

const PASSED: ReadonlySet<ReviewStatus> = new Set([
  ReviewStatus.PASSED,
  ReviewStatus.PASSED_WITH_NOTES,
]);

export const defaultGate = (taskTypeCode: string | null): EffectiveGate => ({
  // A task with no type needs every gate (N6): no type must never mean no gate.
  requiresQa: taskTypeCode === null || DEFAULT_QA_TYPE_CODES.has(taskTypeCode),
  requiresReview: true,
  requiresApproval: true,
  approverUserId: null,
  approverRole: null,
  configured: false,
});

export const fromRule = (rule: GateRule): EffectiveGate => ({
  requiresQa: rule.requiresQa,
  requiresReview: rule.requiresReview,
  requiresApproval: rule.requiresApproval,
  approverUserId: rule.approverUserId,
  approverRole: rule.approverRole,
  configured: true,
});

/**
 * The QA, review and approval gates (PRs 6.3 and 7.3). A missing, pending,
 * failed or cancelled result never counts as a pass: only the latest
 * non-cancelled review of the kind, when it passed, does.
 */
@Injectable()
export class GatesService {
  constructor(private readonly prisma: PrismaService) {}

  async gateFor(
    task: { projectId: string; taskTypeId: string | null },
    db: Db = this.prisma,
  ): Promise<EffectiveGate> {
    if (!task.taskTypeId) return defaultGate(null);
    const rule = await db.gateRule.findUnique({
      where: {
        projectId_taskTypeId: { projectId: task.projectId, taskTypeId: task.taskTypeId },
      },
    });
    if (rule) return fromRule(rule);
    const type = await db.taskType.findUnique({
      where: { id: task.taskTypeId },
      select: { code: true },
    });
    return defaultGate(type?.code ?? null);
  }

  /** Whether the latest non-cancelled QA review (or other review) of the task passed. */
  async latestPassed(db: Db, taskId: string, qa: boolean): Promise<boolean> {
    const latest = await db.review.findFirst({
      where: {
        taskId,
        status: { not: ReviewStatus.CANCELLED },
        reviewType: qa ? ReviewType.QA : { not: ReviewType.QA },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { status: true },
    });
    return latest !== null && PASSED.has(latest.status);
  }

  /**
   * Before a task enters the approval status: QA (6.4 in the PRD: "cannot enter
   * Approval until QA review passed if QA required") and review, when required.
   * Run inside the transaction that moves the task.
   */
  async assertReadyForApproval(
    db: Db,
    task: { id: string; projectId: string; taskTypeId: string | null },
  ): Promise<void> {
    const gate = await this.gateFor(task, db);
    await this.assertReviewGates(db, task.id, gate);
  }

  /**
   * Before a task enters a done status (matrix O-4, T-11). Run inside the
   * transaction that moves it, after the version-guarded update has locked the
   * task row, so neither the approval nor the reviews can change under it.
   */
  async assertCanComplete(
    db: Db,
    task: {
      id: string;
      projectId: string;
      taskTypeId: string | null;
      status: { isApproval: boolean };
    },
  ): Promise<void> {
    const gate = await this.gateFor(task, db);
    if (gate.requiresApproval) {
      const latest = task.status.isApproval
        ? await db.taskApprovalRequest.findFirst({
            where: { taskId: task.id },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: { status: true },
          })
        : null;
      if (latest?.status !== TaskApprovalStatus.APPROVED) {
        throw conflict(
          'approval_required',
          'The task needs an approved approval request before it can be completed',
        );
      }
    }
    await this.assertReviewGates(db, task.id, gate);
  }

  private async assertReviewGates(db: Db, taskId: string, gate: EffectiveGate) {
    if (gate.requiresQa && !(await this.latestPassed(db, taskId, true))) {
      throw conflict('qa_required', 'The task needs a passed QA review first');
    }
    if (gate.requiresReview && !(await this.latestPassed(db, taskId, false))) {
      throw conflict('review_required', 'The task needs a passed review first');
    }
  }
}
