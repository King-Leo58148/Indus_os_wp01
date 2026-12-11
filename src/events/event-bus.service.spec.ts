import { EventBusService } from './event-bus.service';

describe('EventBusService', () => {
  let bus: EventBusService;

  beforeEach(() => {
    bus = new EventBusService();
  });

  const baseEvent = (overrides: Partial<Record<string, unknown>> = {}) => ({
    eventName: 'task.assigned' as const,
    recordId: 'task-1',
    actorId: 'user-1',
    timestamp: new Date().toISOString(),
    correlationId: 'corr-1',
    idempotencyKey: 'idem-1',
    payload: {},
    ...overrides,
  });

  it('dispatches an emitted event to every subscriber of that eventName', async () => {
    const handlerA = jest.fn();
    const handlerB = jest.fn();
    bus.subscribe('task.assigned', handlerA);
    bus.subscribe('task.assigned', handlerB);

    await bus.emit(baseEvent());

    expect(handlerA).toHaveBeenCalledTimes(1);
    expect(handlerB).toHaveBeenCalledTimes(1);
  });

  it('does not dispatch twice for the same idempotencyKey', async () => {
    const handler = jest.fn();
    bus.subscribe('task.assigned', handler);

    await bus.emit(baseEvent({ idempotencyKey: 'dup-key' }));
    await bus.emit(baseEvent({ idempotencyKey: 'dup-key' }));

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('still calls other subscribers when one subscriber throws', async () => {
    const failing = jest.fn().mockRejectedValue(new Error('boom'));
    const healthy = jest.fn();
    bus.subscribe('task.assigned', failing);
    bus.subscribe('task.assigned', healthy);

    await bus.emit(baseEvent({ idempotencyKey: 'idem-2' }));

    expect(healthy).toHaveBeenCalledTimes(1);
  });
});
