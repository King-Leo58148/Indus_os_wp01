import { ActivityEvent, Status, Task } from '@prisma/client';
import { TaskActivityDto, TaskResponseDto } from './dto/tasks.dto';

const day = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;

export function toResponse(task: Task & { status: Status }): TaskResponseDto {
  return {
    id: task.id,
    projectId: task.projectId,
    listId: task.listId,
    parentTaskId: task.parentTaskId,
    taskTypeId: task.taskTypeId,
    title: task.title,
    description: task.description,
    status: {
      id: task.status.id,
      name: task.status.name,
      category: task.status.category,
    },
    priority: task.priority,
    assigneeId: task.assigneeId,
    reviewerId: task.reviewerId,
    createdBy: task.createdBy,
    startDate: day(task.startDate),
    dueDate: day(task.dueDate),
    completedAt: task.completedAt?.toISOString() ?? null,
    cancelledAt: task.cancelledAt?.toISOString() ?? null,
    cancelReason: task.cancelReason,
    reopenCount: task.reopenCount,
    version: task.version,
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
  };
}

export function toActivity(event: ActivityEvent): TaskActivityDto {
  return {
    id: Number(event.id),
    eventType: event.eventType,
    actorId: event.actorId,
    before: event.beforeJson,
    after: event.afterJson,
    metadata: event.metadata,
    createdAt: event.createdAt.toISOString(),
  };
}
