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
   * about someone else's (an assignment, an approval). */
  recipientUserId?: string;
};

/** A string field from a DomainEvent's payload, or undefined if it's
 * missing/not a string — payload is typed as Record<string, unknown>
 * because it crosses a module boundary we don't control the producer of. */
function payloadString(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === 'string' ? value : undefined;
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
  }),
  'task.cancelled': (e) => ({
    category: NotificationCategory.TASK_CANCELLED,
    title: 'Task cancelled',
    message: `Task ${e.recordId} was cancelled.`,
  }),
  'document.approved': (e) => ({
    category: NotificationCategory.PROJECT_UPDATE,
    title: 'Document approved',
    message: `Document ${e.recordId} was approved.`,
  }),
  'github.pull_request.updated': (e) => ({
    category: NotificationCategory.PROJECT_UPDATE,
    title: 'Pull request updated',
    message: `Pull request ${e.recordId} was updated.`,
  }),
  // Stubbed ahead of Dev 2's contracts PR — field names (approverId,
  // requestedBy) are what he said he'll send; confirm before he emits.
  // No dedicated NotificationCategory for a decided approval yet (would
  // need a migration), so it falls back to PROJECT_UPDATE for now.
  'approval.requested': (e) => ({
    category: NotificationCategory.APPROVAL_REQUEST,
    title: 'Approval requested',
    message: `Task ${e.recordId} needs your approval.`,
    recipientUserId: payloadString(e.payload, 'approverId'),
  }),
  'approval.decided': (e) => ({
    category: NotificationCategory.PROJECT_UPDATE,
    title: 'Approval decided',
    message: `Your approval request for task ${e.recordId} was decided.`,
    recipientUserId: payloadString(e.payload, 'requestedBy'),
  }),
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
