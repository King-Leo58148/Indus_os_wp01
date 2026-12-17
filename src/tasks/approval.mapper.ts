import { TaskApprovalRequest, TaskApprovalStatus } from '@prisma/client';
import { ApprovalResponseDto } from './dto/approvals.dto';

// Overdue is worked out when read: nothing runs at the deadline (decided: no job).
export const toApproval = (
  approval: TaskApprovalRequest,
  now: Date = new Date(),
): ApprovalResponseDto => ({
  id: approval.id,
  taskId: approval.taskId,
  requestedBy: approval.requestedBy,
  approverId: approval.approverId,
  status: approval.status,
  dueAt: approval.dueAt?.toISOString() ?? null,
  overdue:
    approval.status === TaskApprovalStatus.PENDING &&
    approval.dueAt !== null &&
    approval.dueAt.getTime() < now.getTime(),
  createdAt: approval.createdAt.toISOString(),
  updatedAt: approval.updatedAt.toISOString(),
});
