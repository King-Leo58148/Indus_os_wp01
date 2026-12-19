import { ForbiddenException } from '@nestjs/common';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { DashboardsService } from './dashboards.service';

const user = {
  userId: 'user-1',
  roles: ['EMPLOYEE'],
  scopeDivisions: ['Engineering'],
} as AuthenticatedUser;

function setup() {
  const prisma = {
    task: { count: jest.fn() },
    projectMember: { count: jest.fn() },
    taskApprovalRequest: { count: jest.fn() },
    qaTestResult: { count: jest.fn() },
    release: { count: jest.fn() },
    project: { count: jest.fn() },
    product: { count: jest.fn() },
  };
  const service = new DashboardsService(prisma as never);
  return { service, prisma };
}

describe('DashboardsService', () => {
  it('returns personal home counts from real source records', async () => {
    const { service, prisma } = setup();
    prisma.task.count.mockResolvedValueOnce(5).mockResolvedValueOnce(2);
    prisma.projectMember.count.mockResolvedValue(3);
    prisma.taskApprovalRequest.count.mockResolvedValue(1);
    prisma.qaTestResult.count
      .mockResolvedValueOnce(4)
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(1);
    prisma.release.count.mockResolvedValue(2);

    await expect(service.home(user)).resolves.toEqual({
      assignedTasks: 5,
      overdueTasks: 2,
      projects: 3,
      pendingApprovals: 1,
      qaPassed: 4,
      qaFailed: 2,
      qaBlocked: 1,
      readyReleases: 2,
    });
  });

  it('returns executive counts for a manager and scopes product/release counts', async () => {
    const { service, prisma } = setup();
    prisma.project.count.mockResolvedValue(8);
    prisma.task.count.mockResolvedValue(40);
    prisma.product.count.mockResolvedValue(5);
    prisma.qaTestResult.count
      .mockResolvedValueOnce(20)
      .mockResolvedValueOnce(3)
      .mockResolvedValueOnce(2);
    prisma.release.count.mockResolvedValue(4);

    await expect(service.executive({ ...user, roles: ['MANAGER'] })).resolves.toEqual({
      projects: 8,
      tasks: 40,
      products: 5,
      qaPassed: 20,
      qaFailed: 3,
      qaBlocked: 2,
      readyReleases: 4,
    });
    expect(prisma.product.count).toHaveBeenCalledWith({
      where: {
        deletedAt: null,
        division: { in: ['Engineering'], mode: 'insensitive' },
      },
    });
  });

  it('refuses the executive dashboard to a non-executive role', async () => {
    const { service } = setup();

    await expect(service.executive(user)).rejects.toThrow(ForbiddenException);
  });
});
