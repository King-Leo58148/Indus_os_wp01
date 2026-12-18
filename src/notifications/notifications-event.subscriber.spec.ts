import { DomainEvent, DomainEventName } from '../contracts/interfaces';
import {
  EVENT_NOTIFICATION_MAP,
  registerNotificationSubscriptions,
} from './notifications-event.subscriber';

describe('registerNotificationSubscriptions', () => {
  it('subscribes a handler for every DomainEventName and forwards to publishFromEvent with the mapped category', () => {
    const mockEventBus = { subscribe: jest.fn() };
    const mockNotifications = { publishFromEvent: jest.fn() };

    registerNotificationSubscriptions(mockEventBus as never, mockNotifications as never);

    const expectedEventNames: DomainEventName[] = [
      'task.assigned',
      'task.submitted',
      'task.reviewed',
      'task.qa_requested',
      'qa.completed',
      'task.completed',
      'task.reopened',
      'task.cancelled',
      'document.approved',
      'github.pull_request.updated',
      'approval.requested',
      'approval.decided',
    ];
    expect(mockEventBus.subscribe).toHaveBeenCalledTimes(expectedEventNames.length);
    const subscribedNames = mockEventBus.subscribe.mock.calls.map((call) => call[0]);
    expect(subscribedNames.sort()).toEqual([...expectedEventNames].sort());

    const taskAssignedCall = mockEventBus.subscribe.mock.calls.find(
      (call) => call[0] === 'task.assigned',
    );
    const handler = taskAssignedCall[1];
    const event: DomainEvent = {
      eventName: 'task.assigned',
      recordId: 'task-1',
      actorId: 'user-1',
      timestamp: '2026-12-11T00:00:00.000Z',
      correlationId: 'corr-1',
      idempotencyKey: 'idem-1',
      orgId: 'org-1',
      schemaVersion: '1.0',
      payload: {},
    };

    handler(event);

    expect(mockNotifications.publishFromEvent).toHaveBeenCalledWith(
      event,
      expect.objectContaining({ category: 'TASK_ASSIGNED' }),
    );

    const reopenedCall = mockEventBus.subscribe.mock.calls.find(
      (call) => call[0] === 'task.reopened',
    );
    reopenedCall[1]({ ...event, eventName: 'task.reopened' });
    expect(mockNotifications.publishFromEvent).toHaveBeenCalledWith(
      expect.objectContaining({ eventName: 'task.reopened' }),
      expect.objectContaining({ category: 'TASK_REOPENED' }),
    );

    const cancelledCall = mockEventBus.subscribe.mock.calls.find(
      (call) => call[0] === 'task.cancelled',
    );
    cancelledCall[1]({ ...event, eventName: 'task.cancelled' });
    expect(mockNotifications.publishFromEvent).toHaveBeenCalledWith(
      expect.objectContaining({ eventName: 'task.cancelled' }),
      expect.objectContaining({ category: 'TASK_CANCELLED' }),
    );
  });

  describe('EVENT_NOTIFICATION_MAP recipient resolution', () => {
    const baseEvent: DomainEvent = {
      eventName: 'task.assigned',
      recordId: 'task-1',
      actorId: 'actor-1',
      timestamp: '2026-12-11T00:00:00.000Z',
      correlationId: 'corr-1',
      idempotencyKey: 'idem-1',
      orgId: 'org-1',
      schemaVersion: '1.0',
      payload: {},
    };

    it('task.assigned points at payload.assigneeId, not the actor who assigned it', () => {
      const mapping = EVENT_NOTIFICATION_MAP['task.assigned']({
        ...baseEvent,
        payload: { assigneeId: 'assignee-1' },
      });
      expect(mapping.recipientUserId).toBe('assignee-1');
    });

    it('approval.requested points at payload.approverId', () => {
      const mapping = EVENT_NOTIFICATION_MAP['approval.requested']({
        ...baseEvent,
        eventName: 'approval.requested',
        payload: { approverId: 'approver-1' },
      });
      expect(mapping.recipientUserId).toBe('approver-1');
    });

    it('approval.decided points at payload.requestedBy', () => {
      const mapping = EVENT_NOTIFICATION_MAP['approval.decided']({
        ...baseEvent,
        eventName: 'approval.decided',
        payload: { requestedBy: 'requester-1' },
      });
      expect(mapping.recipientUserId).toBe('requester-1');
    });

    it('falls back to undefined (resolved to the actor downstream) when the payload field is missing', () => {
      const mapping = EVENT_NOTIFICATION_MAP['task.assigned'](baseEvent);
      expect(mapping.recipientUserId).toBeUndefined();
    });
  });
});
