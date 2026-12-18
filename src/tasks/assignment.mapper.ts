import { TaskAssignment } from '@prisma/client';
import { AssignmentVia, TaskAssignmentDto } from './dto/assignments.dto';

export const toAssignment = (row: TaskAssignment): TaskAssignmentDto => ({
  id: row.id,
  taskId: row.taskId,
  previousAssigneeId: row.previousAssigneeId,
  assigneeId: row.assigneeId,
  assignedBy: row.assignedBy,
  reason: row.reason,
  via: row.via as AssignmentVia,
  assignedAt: row.assignedAt.toISOString(),
});
