import { NotificationCategory } from '@prisma/client';
import { DomainEvent, DomainEventName } from '../contracts/interfaces';
import { EventBusService } from '../events/event-bus.service';
import { NotificationsService } from './notifications.service';

type EventNotificationMapping = {
  category: NotificationCategory;
  title: string;
  message: string;
  /** Who gets the notification. Omitted means event.actorId (the person
   * who acted) — right for an event about your own action, wrong for one
   * about someone else's (an assignment, an approval). A recipient equal
   * to the actor means "you did this to yourself": no notice is sent. */
  /** `null`: nobody to tell, so no notice (e.g. an actor that isn't a user). */
  recipientUserId?: string | null;
  /** What the notice links to. Omitted means the event's own record. */
  referenceEntity?: string;
  referenceId?: string;
};

/** A string field from a DomainEvent's payload, or undefined if it's
 * missing/not a string — payload is typed as Record<string, unknown>
 * because it crosses a module boundary we don't control the producer of. */
function payloadString(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === 'string' ? value : undefined;
}

/** The first of the payload's named users who isn't the actor — so
 * cancelling your own task tells its creator, not you. The actor (so no
 * notice) if everyone named is the actor; undefined if none is named. */
function firstOtherThanActor(event: DomainEvent, keys: string[]): string | undefined {
  let named = false;
  for (const key of keys) {
    const id = payloadString(event.payload, key);
    if (id && id !== event.actorId) return id;
    if (id) named = true;
  }
  return named ? event.actorId : undefined;
}

/** `"Fix login"` when the payload has the task's title, else `task <id>`. */
function taskLabel(event: DomainEvent): string {
  const title = payloadString(event.payload, 'taskTitle');
  return title ? `"${title}"` : `task ${event.recordId}`;
}

/** `2026-12-21 09:00 UTC` */
function utcMinute(iso: string): string {
  return `${new Date(iso).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** How each approval decision reads in a notice: [title, sentence]. */
const DECISION_TEXT: Record<string, [string, string]> = {
  APPROVED: ['Approved', 'approved'],
  REJECTED: ['Rejected', 'rejected'],
  CHANGES_REQUESTED: ['Changes requested', 'sent back with changes requested'],
};

/** Links the notice to the approval when the payload names one. */
function approvalLink(event: DomainEvent): Pick<EventNotificationMapping, 'referenceEntity' | 'referenceId'> {
  const approvalId = payloadString(event.payload, 'approvalId');
  return approvalId ? { referenceEntity: 'approvals', referenceId: approvalId } : {};
}

export const EVENT_NOTIFICATION_MAP: Record<
  DomainEventName,
  (event: DomainEvent) => EventNotificationMapping
> = {
  'task.assigned': (e) => ({
    category: NotificationCategory.TASK_ASSIGNED,
    title: 'New task assigned',
    message: `Task ${e.recordId} was assigned to you.`,
    recipientUserId: payloadString(e.payload, 'assigneeId'),
  }),
  'task.submitted': (e) => ({
    category: NotificationCategory.REVIEW_REQUEST,
    title: 'Task submitted for review',
    message: `Task ${e.recordId} is awaiting your review.`,
  }),
  'task.reviewed': (e) => ({
    category: NotificationCategory.PROJECT_UPDATE,
    title: 'Task review completed',
    message: `Task ${e.recordId} has been reviewed.`,
  }),
  'task.qa_requested': (e) => ({
    category: NotificationCategory.APPROVAL_REQUEST,
    title: 'QA requested',
    message: `Task ${e.recordId} needs QA.`,
  }),
  'qa.completed': (e) => ({
    category: NotificationCategory.QA_RESULT,
    title: 'QA completed',
    message: `QA finished for task ${e.recordId}.`,
  }),
  'task.completed': (e) => ({
    category: NotificationCategory.PROJECT_UPDATE,
    title: 'Task completed',
    message: `Task ${e.recordId} was completed.`,
  }),
  'task.reopened': (e) => ({
    category: NotificationCategory.TASK_REOPENED,
    title: 'Task reopened',
    message: `Task ${e.recordId} was reopened.`,
    recipientUserId: firstOtherThanActor(e, ['assigneeId', 'createdBy']),
  }),
  'task.cancelled': (e) => ({
    category: NotificationCategory.TASK_CANCELLED,
    title: 'Task cancelled',
    message: `Task ${e.recordId} was cancelled.`,
    recipientUserId: firstOtherThanActor(e, ['assigneeId', 'createdBy']),
  }),
  'document.approved': (e) => ({
    category: NotificationCategory.PROJECT_UPDATE,
    title: 'Document approved',
    message: `Document ${e.recordId} was approved.`,
    recipientUserId: payloadString(e.payload, 'ownerUserId'),
  }),
  // The actor is `github:<login>`, not a user, so falling back to it would
  // fail: tell the linked task's assignee (payload.assigneeId), else nobody.
  'github.pull_request.updated': (e) => {
    const repo = payloadString(e.payload, 'repository');
    const state = payloadString(e.payload, 'state');
    const taskId = payloadString(e.payload, 'taskId');
    const title = payloadString(e.payload, 'taskTitle');
    const task = title ? `"${title}"` : taskId ? `task ${taskId}` : 'a task';
    return {
      category: NotificationCategory.PROJECT_UPDATE,
      title: `Pull request #${e.recordId}${repo ? ` in ${repo}` : ''} updated`,
      message: `Pull request #${e.recordId}${repo ? ` in ${repo}` : ''}, linked to ${task}, is now ${state ?? 'updated'}.`,
      recipientUserId: payloadString(e.payload, 'assigneeId') ?? null,
      ...(taskId ? { referenceEntity: 'tasks', referenceId: taskId } : {}),
    };
  },
  // Payload field names (approverId, requestedBy) are what Dev 2 said
  // he'll send; confirm before he emits.
  'approval.requested': (e) => {
    const dueAt = payloadString(e.payload, 'dueAt');
    const due = dueAt && !Number.isNaN(Date.parse(dueAt)) ? ` by ${utcMinute(dueAt)}` : '';
    return {
      category: NotificationCategory.APPROVAL_REQUEST,
      title: `Approval requested: ${taskLabel(e)}`,
      message: `${taskLabel(e)} needs your approval${due}.`,
      recipientUserId: payloadString(e.payload, 'approverId'),
      ...approvalLink(e),
    };
  },
  'approval.decided': (e) => {
    const decision = payloadString(e.payload, 'decision');
    const [title, outcome] = (decision && DECISION_TEXT[decision]) || ['Approval decided', 'decided'];
    return {
      category: NotificationCategory.APPROVAL_DECIDED,
      title: `${title}: ${taskLabel(e)}`,
      message: `Your approval request for ${taskLabel(e)} was ${outcome}.`,
      recipientUserId: payloadString(e.payload, 'requestedBy'),
      ...approvalLink(e),
    };
  },
};

export function registerNotificationSubscriptions(
  eventBus: EventBusService,
  notifications: NotificationsService,
): void {
  for (const eventName of Object.keys(EVENT_NOTIFICATION_MAP) as DomainEventName[]) {
    eventBus.subscribe(eventName, (event) =>
      notifications.publishFromEvent(event, EVENT_NOTIFICATION_MAP[eventName](event)),
    );
  }
}
