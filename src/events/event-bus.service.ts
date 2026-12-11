import { Injectable } from '@nestjs/common';
import { DomainEvent, DomainEventName, IEventBus } from '../contracts/interfaces';

type EventHandler<TPayload = Record<string, unknown>> = (
  event: DomainEvent<TPayload>,
) => Promise<void> | void;

const MAX_SEEN_IDEMPOTENCY_KEYS = 10_000;

@Injectable()
export class EventBusService implements IEventBus {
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
    await Promise.allSettled(handlers.map((handler) => handler(erasedEvent)));
  }

  subscribe<TPayload = Record<string, unknown>>(
    eventName: DomainEventName,
    handler: EventHandler<TPayload>,
  ): void {
    const existing = this.subscribers.get(eventName) ?? [];
    existing.push(handler as EventHandler);
    this.subscribers.set(eventName, existing);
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
