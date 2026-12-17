import { DomainEvent, DomainEventName } from '../contracts/interfaces';
import { registerNotificationSubscriptions } from './notifications-event.subscriber';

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
      'document.approved',
      'github.pull_request.updated',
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
  });
});
