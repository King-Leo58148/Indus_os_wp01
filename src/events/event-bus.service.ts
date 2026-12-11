import { Injectable, Logger } from '@nestjs/common';
import { DomainEvent, DomainEventName, IEventBus } from '../contracts/interfaces';

type EventHandler<TPayload = Record<string, unknown>> = (
  event: DomainEvent<TPayload>,
) => Promise<void> | void;

const MAX_SEEN_IDEMPOTENCY_KEYS = 10_000;

@Injectable()
export class EventBusService implements IEventBus {
  private readonly logger = new Logger(EventBusService.name);
  private readonly subscribers = new Map<DomainEventName, EventHandler[]>();
  private readonly seenIdempotencyKeys = new Set<string>();

  async emit<TPayload = Record<string, unknown>>(
    event: DomainEvent<TPayload>,
  ): Promise<void> {
    if (this.seenIdempotencyKeys.has(event.idempotencyKey)) {
      return;
    }
    this.rememberIdempotencyKey(event.idempotencyKey);

    const handlers = this.subscribers.get(event.eventName) ?? [];
    const erasedEvent = event as unknown as DomainEvent<Record<string, unknown>>;
    const results = await Promise.allSettled(
      handlers.map((handler) => this.runHandler(handler, erasedEvent)),
    );

    for (const result of results) {
      if (result.status === 'rejected') {
        this.logger.error(
          `Subscriber failed for event ${event.eventName} ` +
            `(idempotencyKey=${event.idempotencyKey}, correlationId=${event.correlationId}): ` +
            `${result.reason}`,
        );
      }
    }
  }

  subscribe<TPayload = Record<string, unknown>>(
    eventName: DomainEventName,
    handler: EventHandler<TPayload>,
  ): void {
    const existing = this.subscribers.get(eventName) ?? [];
    existing.push(handler as EventHandler);
    this.subscribers.set(eventName, existing);
  }

  // Wrapping the call in an async function turns a synchronous throw from
  // `handler` into a rejected promise, so Promise.allSettled still isolates
  // this handler's failure from the others instead of the whole .map()
  // throwing before every handler has been invoked.
  private async runHandler(
    handler: EventHandler,
    event: DomainEvent<Record<string, unknown>>,
  ): Promise<void> {
    await handler(event);
  }

  private rememberIdempotencyKey(key: string): void {
    if (this.seenIdempotencyKeys.size >= MAX_SEEN_IDEMPOTENCY_KEYS) {
      const oldest = this.seenIdempotencyKeys.values().next().value;
      if (oldest !== undefined) {
        this.seenIdempotencyKeys.delete(oldest);
      }
    }
    this.seenIdempotencyKeys.add(key);
  }
}
