import { Injectable } from '@nestjs/common';
import { TaskApprovalStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface WorkloadRow {
  assigneeId: string;
  notStarted: number;
  active: number;
  done: number;
  closed: number;
  total: number;
}

export interface ProjectHealthRow {
  projectId: string;
  projectName: string;
  status: string;
  totalTasks: number;
  activeTasks: number;
  doneTasks: number;
  overdueTasks: number;
}

export interface ApprovalBottleneckRow {
  projectId: string;
  projectName: string;
  pendingApprovals: number;
  overduePendingApprovals: number;
  approvedCount: number;
  rejectedCount: number;
  changesRequestedCount: number;
  cancelledCount: number;
  totalApprovals: number;
}

export interface QaSummary {
  passed: number;
  failed: number;
  blocked: number;
  defectsBySeverity: Record<string, number>;
  defectsByStatus: Record<string, number>;
}

export interface DivisionSummaryRow {
  division: string;
  products: number;
}

/**
 * Raw task/project/approval counts only — not the approved risk-score,
 * capacity or health formulas. Those are an explicit open decision
 * (leadership's risk register: "do not invent ... KPI formulas") pending
 * Product Owner sign-off. qa_pass_rate isn't here at all: there's no
 * QA/Defect table in the schema yet.
 */
@Injectable()
export class ReportingService {
  constructor(private readonly prisma: PrismaService) {}

  async getWorkload(from?: Date, to?: Date): Promise<WorkloadRow[]> {
    const tasks = await this.prisma.task.findMany({
      where: {
        deletedAt: null,
        assigneeId: { not: null },
        ...this.dateRange(from, to),
      },
      select: { assigneeId: true, status: { select: { category: true } } },
    });

    const rows = new Map<string, WorkloadRow>();
    for (const task of tasks) {
      const assigneeId = task.assigneeId as string;
      const row = rows.get(assigneeId) ?? {
        assigneeId,
        notStarted: 0,
        active: 0,
        done: 0,
        closed: 0,
        total: 0,
      };
      row.total += 1;
      switch (task.status.category) {
        case 'NOT_STARTED':
          row.notStarted += 1;
          break;
        case 'ACTIVE':
          row.active += 1;
          break;
        case 'DONE':
          row.done += 1;
          break;
        case 'CLOSED':
          row.closed += 1;
          break;
      }
      rows.set(assigneeId, row);
    }
    return [...rows.values()];
  }

  async getProjectHealth(from?: Date, to?: Date): Promise<ProjectHealthRow[]> {
    const projects = await this.prisma.project.findMany({
      where: { deletedAt: null, ...this.dateRange(from, to) },
      select: {
        id: true,
        name: true,
        status: true,
        tasks: {
          where: { deletedAt: null },
          select: {
            dueDate: true,
            completedAt: true,
            status: { select: { category: true } },
          },
        },
      },
    });

    const now = new Date();
    return projects.map((project) => {
      let activeTasks = 0;
      let doneTasks = 0;
      let overdueTasks = 0;
      for (const task of project.tasks) {
        if (task.status.category === 'DONE' || task.status.category === 'CLOSED') {
          doneTasks += 1;
        } else if (task.status.category === 'ACTIVE') {
          activeTasks += 1;
        }
        if (task.dueDate && !task.completedAt && task.dueDate < now) {
          overdueTasks += 1;
        }
      }
      return {
        projectId: project.id,
        projectName: project.name,
        status: project.status,
        totalTasks: project.tasks.length,
        activeTasks,
        doneTasks,
        overdueTasks,
      };
    });
  }

  async getApprovalBottlenecks(): Promise<ApprovalBottleneckRow[]> {
    const projects = await this.prisma.project.findMany({
      where: { deletedAt: null },
      select: {
        id: true,
        name: true,
        tasks: {
          where: { deletedAt: null },
          select: {
            approvals: { select: { status: true, dueAt: true } },
          },
        },
      },
    });

    const now = new Date();
    return projects.map((project) => {
      let pendingApprovals = 0;
      let overduePendingApprovals = 0;
      let approvedCount = 0;
      let rejectedCount = 0;
      let changesRequestedCount = 0;
      let cancelledCount = 0;
      let totalApprovals = 0;
      for (const task of project.tasks) {
        for (const approval of task.approvals) {
          totalApprovals += 1;
          switch (approval.status) {
            case TaskApprovalStatus.PENDING:
              pendingApprovals += 1;
              if (approval.dueAt && approval.dueAt < now) overduePendingApprovals += 1;
              break;
            case TaskApprovalStatus.APPROVED:
              approvedCount += 1;
              break;
            case TaskApprovalStatus.REJECTED:
              rejectedCount += 1;
              break;
            case TaskApprovalStatus.CHANGES_REQUESTED:
              changesRequestedCount += 1;
              break;
            case TaskApprovalStatus.CANCELLED:
              cancelledCount += 1;
              break;
          }
        }
      }
      return {
        projectId: project.id,
        projectName: project.name,
        pendingApprovals,
        overduePendingApprovals,
        approvedCount,
        rejectedCount,
        changesRequestedCount,
        cancelledCount,
        totalApprovals,
      };
    });
  }

  async getQaSummary(from?: Date, to?: Date): Promise<QaSummary> {
    const [resultCounts, defectCounts] = await Promise.all([
      this.prisma.qaTestResult.groupBy({
        by: ['status'],
        where: {
          deletedAt: null,
          completedAt: this.dateRange(from, to).createdAt,
        },
        _count: { id: true },
      }),
      this.prisma.qaDefect.groupBy({
        by: ['severity', 'status'],
        where: {
          deletedAt: null,
          createdAt: this.dateRange(from, to).createdAt,
        },
        _count: { id: true },
      }),
    ]);
    const summary: QaSummary = {
      passed: 0,
      failed: 0,
      blocked: 0,
      defectsBySeverity: {},
      defectsByStatus: {},
    };
    for (const row of resultCounts) {
      if (row.status === 'PASS') summary.passed = row._count.id;
      if (row.status === 'FAIL') summary.failed = row._count.id;
      if (row.status === 'BLOCKED') summary.blocked = row._count.id;
    }
    for (const row of defectCounts) {
      summary.defectsBySeverity[row.severity] =
        (summary.defectsBySeverity[row.severity] ?? 0) + row._count.id;
      summary.defectsByStatus[row.status] =
        (summary.defectsByStatus[row.status] ?? 0) + row._count.id;
    }
    return summary;
  }

  async getDivisionSummary(from?: Date, to?: Date): Promise<DivisionSummaryRow[]> {
    const rows = await this.prisma.product.groupBy({
      by: ['division'],
      where: {
        deletedAt: null,
        createdAt: this.dateRange(from, to).createdAt,
      },
      _count: { id: true },
      orderBy: { division: 'asc' },
    });
    return rows.map((row) => ({
      division: row.division,
      products: row._count.id,
    }));
  }

  private dateRange(
    from?: Date,
    to?: Date,
  ): {
    createdAt?: { gte?: Date; lte?: Date };
  } {
    if (!from && !to) return {};
    return {
      createdAt: {
        ...(from ? { gte: from } : {}),
        ...(to ? { lte: to } : {}),
      },
    };
  }
}
