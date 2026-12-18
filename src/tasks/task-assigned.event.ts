import { Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { IEventBus } from '../contracts/interfaces';
import { AssignmentVia } from './dto/assignments.dto';

/** What the task.assigned domain event says (agreed with Developer 1). */
export interface TaskAssignedFacts {
  orgId: string;
  taskId: string;
  /** The person who assigned the task (may be the assignee). */
  actorId: string;
  assignmentId: string;
  assigneeId: string;
  previousAssigneeId: string | null;
  via: AssignmentVia;
}

/**
 * The same assignment always gives the same key, so the bus and the
 * notifications table (unique idempotency_key) drop a second copy.
 */
export const taskAssignedKey = (assignmentId: string): string =>
  `task.assigned:${assignmentId}`;

/**
 * Emits task.assigned after the assignment is committed. Developer 1's
 * subscriber notifies payload.assigneeId. Best effort, like task.cancelled and
 * task.reopened: a failure is logged, and the assignment stands. A crash between
 * the commit and this call loses the event (there is no outbox).
 */
export async function emitTaskAssigned(
  eventBus: IEventBus,
  logger: Logger,
  facts: TaskAssignedFacts,
): Promise<void> {
  try {
    await eventBus.emit({
      eventName: 'task.assigned',
      recordId: facts.taskId,
      actorId: facts.actorId,
      timestamp: new Date().toISOString(),
      correlationId: randomUUID(),
      idempotencyKey: taskAssignedKey(facts.assignmentId),
      orgId: facts.orgId,
      schemaVersion: '1.0',
      payload: {
        taskId: facts.taskId,
        assigneeId: facts.assigneeId,
        previousAssigneeId: facts.previousAssigneeId,
        assignmentId: facts.assignmentId,
        via: facts.via,
      },
    });
  } catch (err) {
    logger.error(
      `task.assigned emit failed for task ${facts.taskId}`,
      err instanceof Error ? err.stack : String(err),
    );
  }
}
