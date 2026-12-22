import { ReportingService } from './reporting.service';

describe('ReportingService', () => {
  const mockPrisma = {
    task: { findMany: jest.fn() },
    project: { findMany: jest.fn() },
    qaTestResult: { groupBy: jest.fn() },
    qaDefect: { groupBy: jest.fn() },
    product: { groupBy: jest.fn() },
  };
  let service: ReportingService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ReportingService(mockPrisma as never);
  });

  describe('getWorkload', () => {
    it('counts tasks per assignee by status category', async () => {
      mockPrisma.task.findMany.mockResolvedValue([
        { assigneeId: 'user-1', status: { category: 'ACTIVE' } },
        { assigneeId: 'user-1', status: { category: 'DONE' } },
        { assigneeId: 'user-2', status: { category: 'NOT_STARTED' } },
      ]);

      const result = await service.getWorkload();

      expect(mockPrisma.task.findMany).toHaveBeenCalledWith({
        where: { deletedAt: null, assigneeId: { not: null } },
        select: { assigneeId: true, status: { select: { category: true } } },
      });
      expect(result).toEqual(
        expect.arrayContaining([
          {
            assigneeId: 'user-1',
            notStarted: 0,
            active: 1,
            done: 1,
            closed: 0,
            total: 2,
          },
          {
            assigneeId: 'user-2',
            notStarted: 1,
            active: 0,
            done: 0,
            closed: 0,
            total: 1,
          },
        ]),
      );
      expect(result).toHaveLength(2);
    });

    it('returns an empty list when nobody has an assigned task', async () => {
      mockPrisma.task.findMany.mockResolvedValue([]);

      const result = await service.getWorkload();

      expect(result).toEqual([]);
    });
  });

  describe('getProjectHealth', () => {
    it('counts active/done/overdue tasks per project', async () => {
      const now = new Date();
      const past = new Date(now.getTime() - 86_400_000);
      const future = new Date(now.getTime() + 86_400_000);

      mockPrisma.project.findMany.mockResolvedValue([
        {
          id: 'project-1',
          name: 'Project One',
          status: 'ACTIVE',
          tasks: [
            { dueDate: past, completedAt: null, status: { category: 'ACTIVE' } },
            { dueDate: future, completedAt: null, status: { category: 'ACTIVE' } },
            { dueDate: past, completedAt: now, status: { category: 'DONE' } },
          ],
        },
      ]);

      const result = await service.getProjectHealth();

      expect(result).toEqual([
        {
          projectId: 'project-1',
          projectName: 'Project One',
          status: 'ACTIVE',
          totalTasks: 3,
          activeTasks: 2,
          doneTasks: 1,
          overdueTasks: 1,
        },
      ]);
    });

    it('returns zeroed counts for a project with no tasks', async () => {
      mockPrisma.project.findMany.mockResolvedValue([
        { id: 'project-1', name: 'Empty', status: 'ACTIVE', tasks: [] },
      ]);

      const result = await service.getProjectHealth();

      expect(result).toEqual([
        {
          projectId: 'project-1',
          projectName: 'Empty',
          status: 'ACTIVE',
          totalTasks: 0,
          activeTasks: 0,
          doneTasks: 0,
          overdueTasks: 0,
        },
      ]);
    });
  });

  describe('getApprovalBottlenecks', () => {
    it('counts approvals per project by outcome, and pending-and-overdue', async () => {
      const now = new Date();
      const past = new Date(now.getTime() - 86_400_000);
      const future = new Date(now.getTime() + 86_400_000);

      mockPrisma.project.findMany.mockResolvedValue([
        {
          id: 'project-1',
          name: 'Project One',
          tasks: [
            {
              approvals: [
                { status: 'PENDING', dueAt: past },
                { status: 'PENDING', dueAt: future },
                { status: 'APPROVED', dueAt: past },
                { status: 'REJECTED', dueAt: past },
                { status: 'CHANGES_REQUESTED', dueAt: past },
                { status: 'CANCELLED', dueAt: past },
              ],
            },
            { approvals: [{ status: 'PENDING', dueAt: null }] },
          ],
        },
      ]);

      const result = await service.getApprovalBottlenecks();

      expect(result).toEqual([
        {
          projectId: 'project-1',
          projectName: 'Project One',
          pendingApprovals: 3,
          overduePendingApprovals: 1,
          approvedCount: 1,
          rejectedCount: 1,
          changesRequestedCount: 1,
          cancelledCount: 1,
          totalApprovals: 7,
        },
      ]);
    });

    it('returns zeroed counts for a project with no approvals', async () => {
      mockPrisma.project.findMany.mockResolvedValue([
        { id: 'project-1', name: 'Empty', tasks: [{ approvals: [] }] },
      ]);

      const result = await service.getApprovalBottlenecks();

      expect(result).toEqual([
        {
          projectId: 'project-1',
          projectName: 'Empty',
          pendingApprovals: 0,
          overduePendingApprovals: 0,
          approvedCount: 0,
          rejectedCount: 0,
          changesRequestedCount: 0,
          cancelledCount: 0,
          totalApprovals: 0,
        },
      ]);
    });
  });

  describe('getQaSummary', () => {
    it('aggregates QA outcomes and defect severities/statuses', async () => {
      mockPrisma.qaTestResult.groupBy.mockResolvedValue([
        { status: 'PASS', _count: { id: 3 } },
        { status: 'FAIL', _count: { id: 2 } },
        { status: 'BLOCKED', _count: { id: 1 } },
      ]);
      mockPrisma.qaDefect.groupBy.mockResolvedValue([
        { severity: 'CRITICAL', status: 'OPEN', _count: { id: 2 } },
        { severity: 'HIGH', status: 'RESOLVED', _count: { id: 1 } },
      ]);

      await expect(service.getQaSummary()).resolves.toEqual({
        passed: 3,
        failed: 2,
        blocked: 1,
        defectsBySeverity: { CRITICAL: 2, HIGH: 1 },
        defectsByStatus: { OPEN: 2, RESOLVED: 1 },
      });
    });
  });

  describe('getDivisionSummary', () => {
    it('groups product counts by division', async () => {
      mockPrisma.product.groupBy.mockResolvedValue([
        { division: 'Engineering', _count: { id: 2 } },
        { division: 'Operations', _count: { id: 1 } },
      ]);

      await expect(service.getDivisionSummary()).resolves.toEqual([
        { division: 'Engineering', products: 2 },
        { division: 'Operations', products: 1 },
      ]);
    });
  });
});
