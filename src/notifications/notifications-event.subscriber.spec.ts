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

    it('approval.decided uses the APPROVAL_DECIDED category', () => {
      const mapping = EVENT_NOTIFICATION_MAP['approval.decided']({
        ...baseEvent,
        eventName: 'approval.decided',
      });
      expect(mapping.category).toBe('APPROVAL_DECIDED');
    });

    it('document.approved points at the document owner, not the approver', () => {
      const mapping = EVENT_NOTIFICATION_MAP['document.approved']({
        ...baseEvent,
        eventName: 'document.approved',
        actorId: 'approver-1',
        payload: { ownerUserId: 'owner-1' },
      });
      expect(mapping.recipientUserId).toBe('owner-1');
    });

    it.each(['task.cancelled', 'task.reopened'] as const)(
      '%s notifies the assignee when someone else acted',
      (name) => {
        const mapping = EVENT_NOTIFICATION_MAP[name]({
          ...baseEvent,
          eventName: name,
          actorId: 'lead-1',
          payload: { assigneeId: 'assignee-1', createdBy: 'creator-1' },
        });
        expect(mapping.recipientUserId).toBe('assignee-1');
      },
    );

    it.each(['task.cancelled', 'task.reopened'] as const)(
      '%s notifies the creator when the assignee acted on their own task',
      (name) => {
        const mapping = EVENT_NOTIFICATION_MAP[name]({
          ...baseEvent,
          eventName: name,
          actorId: 'assignee-1',
          payload: { assigneeId: 'assignee-1', createdBy: 'creator-1' },
        });
        expect(mapping.recipientUserId).toBe('creator-1');
      },
    );

    it('task.cancelled resolves to the actor (so no notice) when they are both assignee and creator', () => {
      const mapping = EVENT_NOTIFICATION_MAP['task.cancelled']({
        ...baseEvent,
        eventName: 'task.cancelled',
        actorId: 'solo-1',
        payload: { assigneeId: 'solo-1', createdBy: 'solo-1' },
      });
      expect(mapping.recipientUserId).toBe('solo-1');
    });

    it('approval.requested names the task and due date and links to the approval', () => {
      const mapping = EVENT_NOTIFICATION_MAP['approval.requested']({
        ...baseEvent,
        eventName: 'approval.requested',
        payload: {
          approverId: 'approver-1',
          approvalId: 'approval-1',
          taskTitle: 'Fix login',
          dueAt: '2026-12-21T09:00:00.000Z',
        },
      });
      expect(mapping.title).toBe('Approval requested: "Fix login"');
      expect(mapping.message).toBe(
        '"Fix login" needs your approval by 2026-12-21 09:00 UTC.',
      );
      expect(mapping.referenceEntity).toBe('approvals');
      expect(mapping.referenceId).toBe('approval-1');
    });

    it.each([
      ['APPROVED', 'Approved: "Fix login"', 'was approved.'],
      ['REJECTED', 'Rejected: "Fix login"', 'was rejected.'],
      [
        'CHANGES_REQUESTED',
        'Changes requested: "Fix login"',
        'was sent back with changes requested.',
      ],
    ])('approval.decided %s says the outcome', (decision, title, ending) => {
      const mapping = EVENT_NOTIFICATION_MAP['approval.decided']({
        ...baseEvent,
        eventName: 'approval.decided',
        payload: {
          requestedBy: 'requester-1',
          approvalId: 'approval-1',
          taskTitle: 'Fix login',
          decision,
        },
      });
      expect(mapping.title).toBe(title);
      expect(mapping.message.endsWith(ending)).toBe(true);
      expect(mapping.referenceId).toBe('approval-1');
    });

    it('approval texts fall back to the task id when the payload has no title, decision or due date', () => {
      const requested = EVENT_NOTIFICATION_MAP['approval.requested']({
        ...baseEvent,
        eventName: 'approval.requested',
      });
      expect(requested.message).toBe('task task-1 needs your approval.');
      expect(requested.referenceEntity).toBeUndefined();
      const decided = EVENT_NOTIFICATION_MAP['approval.decided']({
        ...baseEvent,
        eventName: 'approval.decided',
      });
      expect(decided.title).toBe('Approval decided: task task-1');
    });

    it('falls back to undefined (resolved to the actor downstream) when the payload field is missing', () => {
      const mapping = EVENT_NOTIFICATION_MAP['task.assigned'](baseEvent);
      expect(mapping.recipientUserId).toBeUndefined();
    });
  });

  describe('github.pull_request.updated', () => {
    const event = (payload: Record<string, unknown>): DomainEvent => ({
      eventName: 'github.pull_request.updated',
      recordId: '42',
      actorId: 'github:octocat',
      timestamp: '2026-12-20T00:00:00.000Z',
      correlationId: 'delivery-1',
      idempotencyKey: 'delivery-1',
      orgId: 'org-1',
      schemaVersion: '1',
      payload,
    });

    it('tells the linked task assignee, links to the task, and names the PR and its state', () => {
      const mapping = EVENT_NOTIFICATION_MAP['github.pull_request.updated'](
        event({
          taskId: 'task-7',
          taskTitle: 'Fix login',
          assigneeId: 'user-9',
          repository: 'acme/api',
          state: 'closed',
        }),
      );
      expect(mapping).toMatchObject({
        recipientUserId: 'user-9',
        referenceEntity: 'tasks',
        referenceId: 'task-7',
        title: 'Pull request #42 in acme/api updated',
        message: 'Pull request #42 in acme/api, linked to "Fix login", is now closed.',
      });
    });

    it('tells nobody without an assignee, never the github: actor', () => {
      const mapping = EVENT_NOTIFICATION_MAP['github.pull_request.updated'](
        event({ taskId: 'task-7' }),
      );
      expect(mapping.recipientUserId).toBeNull();
      expect(mapping.message).toBe(
        'Pull request #42, linked to task task-7, is now updated.',
      );
    });
  });
});
