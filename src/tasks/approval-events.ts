import { Logger } from '@nestjs/common';
import { TaskApprovalOutcome } from '@prisma/client';
import { randomUUID } from 'crypto';
import { DomainEventName, IEventBus } from '../contracts/interfaces';

/** What both approval events carry. Field names agreed with Developer 1. */
interface ApprovalFacts {
  orgId: string;
  taskId: string;
  taskTitle: string;
  /** The person who acted: the requester, or whoever decided. */
  actorId: string;
  approvalId: string;
  approverId: string;
  requestedBy: string;
  /** ISO 8601 (UTC), or null when the request has no deadline. */
  dueAt: string | null;
}

export interface ApprovalDecidedFacts extends ApprovalFacts {
  decision: TaskApprovalOutcome;
  decidedBy: string;
  /** True when an admin decided in place of the named approver. */
  override: boolean;
}

/** One key per approval and event, so a repeat of the same event is dropped. */
export const approvalEventKey = (
  eventName: 'approval.requested' | 'approval.decided',
  approvalId: string,
): string => `${eventName}:${approvalId}`;

// After commit, best effort, like the other task events: a failure is logged and
// the approval stands. A crash between the commit and the emit loses the event.
async function emit(
  eventBus: IEventBus,
  logger: Logger,
  eventName: 'approval.requested' | 'approval.decided',
  facts: ApprovalFacts,
  payload: Record<string, unknown>,
): Promise<void> {
  try {
    await eventBus.emit({
      eventName: eventName as DomainEventName,
      recordId: facts.taskId,
      actorId: facts.actorId,
      timestamp: new Date().toISOString(),
      correlationId: randomUUID(),
      idempotencyKey: approvalEventKey(eventName, facts.approvalId),
      orgId: facts.orgId,
      schemaVersion: '1.0',
      payload,
    });
  } catch (err) {
    logger.error(
      `${eventName} emit failed for approval ${facts.approvalId}`,
      err instanceof Error ? err.stack : String(err),
    );
  }
}

const common = (facts: ApprovalFacts) => ({
  taskId: facts.taskId,
  taskTitle: facts.taskTitle,
  approvalId: facts.approvalId,
  approverId: facts.approverId,
  requestedBy: facts.requestedBy,
  dueAt: facts.dueAt,
});

/** Developer 1's subscriber notifies payload.approverId. */
export function emitApprovalRequested(
  eventBus: IEventBus,
  logger: Logger,
  facts: ApprovalFacts,
): Promise<void> {
  return emit(eventBus, logger, 'approval.requested', facts, common(facts));
}

/** Developer 1's subscriber notifies payload.requestedBy. */
export function emitApprovalDecided(
  eventBus: IEventBus,
  logger: Logger,
  facts: ApprovalDecidedFacts,
): Promise<void> {
  return emit(eventBus, logger, 'approval.decided', facts, {
    ...common(facts),
    decision: facts.decision,
    decidedBy: facts.decidedBy,
    override: facts.override,
  });
}
