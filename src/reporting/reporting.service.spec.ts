import { ReportingService } from './reporting.service';

describe('ReportingService', () => {
  const mockPrisma = {
    task: { findMany: jest.fn() },
    project: { findMany: jest.fn() },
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
});
