import { ForbiddenException, Injectable } from '@nestjs/common';
import { QaResultStatus, ReleaseStatus, TaskApprovalStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { DashboardExecutiveDto, DashboardHomeDto } from './dto/dashboards.dto';

@Injectable()
export class DashboardsService {
  constructor(private readonly prisma: PrismaService) {}

  async home(user: AuthenticatedUser): Promise<DashboardHomeDto> {
    const now = new Date();
    const divisions = this.divisions(user);
    const [
      assignedTasks,
      overdueTasks,
      projects,
      pendingApprovals,
      qaPassed,
      qaFailed,
      qaBlocked,
      readyReleases,
    ] = await Promise.all([
      this.prisma.task.count({
        where: { assigneeId: user.userId, deletedAt: null },
      }),
      this.prisma.task.count({
        where: {
          assigneeId: user.userId,
          dueDate: { lt: now },
          completedAt: null,
          deletedAt: null,
        },
      }),
      this.prisma.projectMember.count({ where: { userId: user.userId } }),
      this.prisma.taskApprovalRequest.count({
        where: {
          approverId: user.userId,
          status: TaskApprovalStatus.PENDING,
        },
      }),
      this.prisma.qaTestResult.count({
        where: { testerId: user.userId, status: QaResultStatus.PASS },
      }),
      this.prisma.qaTestResult.count({
        where: { testerId: user.userId, status: QaResultStatus.FAIL },
      }),
      this.prisma.qaTestResult.count({
        where: { testerId: user.userId, status: QaResultStatus.BLOCKED },
      }),
      this.prisma.release.count({
        where: {
          status: ReleaseStatus.READY,
          deletedAt: null,
          product: this.divisionFilter(divisions),
        },
      }),
    ]);
    return {
      assignedTasks,
      overdueTasks,
      projects,
      pendingApprovals,
      qaPassed,
      qaFailed,
      qaBlocked,
      readyReleases,
    };
  }

  async executive(user: AuthenticatedUser): Promise<DashboardExecutiveDto> {
    if (!user.roles.includes('SUPER_ADMIN') && !user.roles.includes('MANAGER')) {
      throw new ForbiddenException('Executive dashboard requires an executive role');
    }
    const divisions = this.divisions(user);
    const divisionFilter = this.divisionFilter(divisions);
    const [projects, tasks, products, qaPassed, qaFailed, qaBlocked, readyReleases] =
      await Promise.all([
        this.prisma.project.count({
          where: { deletedAt: null },
        }),
        this.prisma.task.count({ where: { deletedAt: null } }),
        this.prisma.product.count({
          where: { deletedAt: null, ...divisionFilter },
        }),
        this.prisma.qaTestResult.count({
          where: { status: QaResultStatus.PASS, deletedAt: null },
        }),
        this.prisma.qaTestResult.count({
          where: { status: QaResultStatus.FAIL, deletedAt: null },
        }),
        this.prisma.qaTestResult.count({
          where: { status: QaResultStatus.BLOCKED, deletedAt: null },
        }),
        this.prisma.release.count({
          where: {
            status: ReleaseStatus.READY,
            deletedAt: null,
            product: divisionFilter,
          },
        }),
      ]);
    return {
      projects,
      tasks,
      products,
      qaPassed,
      qaFailed,
      qaBlocked,
      readyReleases,
    };
  }

  private divisions(user: AuthenticatedUser): string[] | undefined {
    if (user.scopeDivisions.includes(null)) return undefined;
    return user.scopeDivisions.filter(
      (division): division is string => division !== null,
    );
  }

  private divisionFilter(divisions: string[] | undefined) {
    return divisions ? { division: { in: divisions, mode: 'insensitive' as const } } : {};
  }
}
