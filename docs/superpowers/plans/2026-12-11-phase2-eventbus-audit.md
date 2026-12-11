# Phase 2a: EventBus & DB-Backed AuditService Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the `NoopAuditWriterService` stub with a real, DB-backed, idempotent `IAuditWriter`, and implement the first real `IEventBus` so Phase 2's Notifications/Documents work (and later, Dev 2/Dev 3 integration) has something to subscribe to.

**Architecture:** Two small, independent NestJS modules (`AuditModule`, `EventsModule`), each a drop-in replacement/provider for an existing DI token (`CONTRACTS_TOKENS.AUDIT_WRITER`, `CONTRACTS_TOKENS.EVENT_BUS`) already defined in `src/contracts/tokens.ts` and typed in `src/contracts/interfaces.ts`. No existing call site (`auth.service.ts`, `users.service.ts`) changes — they already call `this.auditWriter.write(...)` against the `IAuditWriter` interface.

**Tech Stack:** NestJS, Prisma/PostgreSQL, Jest (existing patterns — unit tests construct the service directly with hand-mocked dependencies, see `src/auth/auth.service.spec.ts`).

**Spec:** `DEVELOPER_1_IMPLEMENTATION_PLAN.md` (Phase 2 section) and `AI_CONTEXT.md` (§4 Proposed Domain Events); interfaces already frozen in `src/contracts/interfaces.ts`.

## Global Constraints

- Only this package's owning modules write to its own tables (`audit_events`); no other module gets direct Prisma access to it.
- All new DB columns/tables follow the existing naming convention: `@map("snake_case")` on fields, `@map("table_name")` on the model, UUID primary keys via `@default(uuid()) @db.Uuid`, `createdAt @default(now())`.
- Never commit secrets; no new env vars needed for this plan.
- Audit writes must be transactional/idempotent for critical operations (spec: "Agree typed service interfaces... ensure idempotency and transactional consistency for critical operations").
- Domain events must carry `recordId`, `actorId`, `timestamp`, `correlationId`, `idempotencyKey` — already enforced by the `DomainEvent` TypeScript type; this plan must not weaken that.

## Review Focus

- Two audit writes with the same `correlationId` and `actionType` must not create two `audit_events` rows (duplicate side effects from a retried operation, e.g. a double-submitted form, must not double the audit trail).
- `write()` called with `actorId: null` (a system/anonymous action) must persist successfully, not throw — the interface explicitly allows `actorId?: string | null`.
- `previousValue`/`newValue` objects must round-trip through Prisma's `Json` columns unchanged (not double-stringified or lossy).
- `EventBus.emit()` called twice with the same `idempotencyKey` must only dispatch to subscribers once (a replayed `task.assigned` must not create two notifications downstream later).
- `EventBus.emit()` must call every subscriber registered for that `eventName`, and one subscriber throwing must not stop the others from running (Audit's handler failing shouldn't block Notifications', or vice versa, once Phase 2b wires them up).

---

### Task 1: `audit_events` Prisma model

**Files:**
- Modify: `prisma/schema.prisma`

**Interfaces:**
- Produces: Prisma model `AuditEvent` → table `audit_events`, fields matching `AuditRecordInput` (`src/contracts/interfaces.ts:1-12`) plus `id`, `createdAt`.

- [ ] **Step 1: Add the model**

```prisma
model AuditEvent {
  id               String   @id @default(uuid()) @db.Uuid
  actorId          String?  @map("actor_id") @db.Uuid
  actionType       String   @map("action_type")
  affectedEntity   String   @map("affected_entity")
  affectedRecordId String   @map("affected_record_id")
  previousValue    Json?    @map("previous_value")
  newValue         Json?    @map("new_value")
  sourceIp         String?  @map("source_ip")
  sessionId        String?  @map("session_id") @db.Uuid
  result           String
  correlationId    String?  @map("correlation_id")
  createdAt        DateTime @default(now()) @map("created_at")

  @@index([affectedEntity, affectedRecordId])
  @@index([actorId])
  @@index([correlationId])
  @@map("audit_events")
}
```

- [ ] **Step 2: Generate and run the migration**

Run: `npm run prisma:generate && npm run prisma:migrate -- --name add_audit_events`
Expected: migration file created under `prisma/migrations/`, exits 0, `AuditEvent` delegate available on `PrismaClient`.

- [ ] **Step 3: Commit**

```bash
git add prisma/schema.prisma prisma/migrations
git commit -m "feat(wp01): add audit_events table"
```

---

### Task 2: `AuditService` (real, DB-backed `IAuditWriter`)

**Files:**
- Create: `src/audit/audit.service.ts`
- Test: `src/audit/audit.service.spec.ts`

**Interfaces:**
- Consumes: `PrismaService` (from `src/prisma/prisma.service.ts`, globally provided), `IAuditWriter` / `AuditRecordInput` (`src/contracts/interfaces.ts`).
- Produces: `export class AuditService implements IAuditWriter { async write(input: AuditRecordInput): Promise<void> }`.

- [ ] **Step 1: Write the failing tests**

```typescript
// src/audit/audit.service.spec.ts
import { AuditService } from './audit.service';

describe('AuditService', () => {
  const mockPrisma = {
    auditEvent: { findFirst: jest.fn(), create: jest.fn() },
  };
  let service: AuditService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new AuditService(mockPrisma as never);
  });

  it('creates an audit_events row with the given fields', async () => {
    mockPrisma.auditEvent.findFirst.mockResolvedValue(null);
    await service.write({
      actorId: 'user-1',
      actionType: 'AUTH_LOGIN',
      affectedEntity: 'users',
      affectedRecordId: 'user-1',
      previousValue: { status: 'ACTIVE' },
      newValue: { status: 'SUSPENDED' },
      sourceIp: '127.0.0.1',
      result: 'SUCCESS',
    });
    expect(mockPrisma.auditEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: 'user-1',
        actionType: 'AUTH_LOGIN',
        previousValue: { status: 'ACTIVE' },
        newValue: { status: 'SUSPENDED' },
        result: 'SUCCESS',
      }),
    });
  });

  it('persists a null actorId for system/anonymous actions', async () => {
    mockPrisma.auditEvent.findFirst.mockResolvedValue(null);
    await service.write({
      actorId: null,
      actionType: 'AUTH_LOGIN',
      affectedEntity: 'users',
      affectedRecordId: 'unknown',
      result: 'DENIED',
    });
    expect(mockPrisma.auditEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ actorId: null }),
    });
  });

  it('skips the insert when a row with the same correlationId and actionType already exists', async () => {
    mockPrisma.auditEvent.findFirst.mockResolvedValue({ id: 'existing-row' });
    await service.write({
      actorId: 'user-1',
      actionType: 'USER_INVITE',
      affectedEntity: 'users',
      affectedRecordId: 'user-2',
      result: 'SUCCESS',
      correlationId: 'corr-1',
    });
    expect(mockPrisma.auditEvent.create).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- audit.service.spec.ts`
Expected: FAIL — `Cannot find module './audit.service'`

- [ ] **Step 3: Implement `AuditService`**

`write(input: AuditRecordInput): Promise<void>` in `src/audit/audit.service.ts`:
- `@Injectable()`, constructor takes `private readonly prisma: PrismaService`.
- When `input.correlationId` is set, `findFirst({ where: { correlationId: input.correlationId, actionType: input.actionType } })` first; if found, return without creating a row.
- Otherwise, `prisma.auditEvent.create({ data: { ...input } })` (map 1:1 — field names already match after Prisma's `@map`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- audit.service.spec.ts`
Expected: PASS (3/3)

- [ ] **Step 5: Commit**

```bash
git add src/audit/audit.service.ts src/audit/audit.service.spec.ts
git commit -m "feat(wp01): add DB-backed idempotent AuditService"
```

---

### Task 3: `AuditModule` and swap-in

**Files:**
- Create: `src/audit/audit.module.ts`
- Modify: `src/contracts/contracts.module.ts`
- Modify: `src/app.module.ts`
- Delete: `src/contracts/stubs/noop-audit-writer.service.ts`

**Interfaces:**
- Consumes: `AuditService` (Task 2), `CONTRACTS_TOKENS.AUDIT_WRITER` (`src/contracts/tokens.ts`).
- Produces: `AuditModule` — `@Global()`, provides `{ provide: CONTRACTS_TOKENS.AUDIT_WRITER, useClass: AuditService }`, exports `CONTRACTS_TOKENS.AUDIT_WRITER`.

- [ ] **Step 1: Create `AuditModule`**

```typescript
// src/audit/audit.module.ts
import { Global, Module } from '@nestjs/common';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { AuditService } from './audit.service';

@Global()
@Module({
  providers: [{ provide: CONTRACTS_TOKENS.AUDIT_WRITER, useClass: AuditService }],
  exports: [CONTRACTS_TOKENS.AUDIT_WRITER],
})
export class AuditModule {}
```

- [ ] **Step 2: Remove the stub provider from `ContractsModule`**

In `src/contracts/contracts.module.ts`, remove the `NoopAuditWriterService` import and its provider/export entry for `CONTRACTS_TOKENS.AUDIT_WRITER` (now owned by `AuditModule`).

- [ ] **Step 3: Delete the now-unused stub**

Delete `src/contracts/stubs/noop-audit-writer.service.ts`.

- [ ] **Step 4: Register `AuditModule` in `AppModule`**

Add `AuditModule` to the `imports` array in `src/app.module.ts`, alongside `ContractsModule`.

- [ ] **Step 5: Run the full unit suite**

Run: `npm test`
Expected: all suites pass (existing `auth.service.spec.ts` / `scope.guard.spec.ts` are unaffected — they mock `IAuditWriter` directly, not `ContractsModule`).

- [ ] **Step 6: Build check**

Run: `npm run build`
Expected: exits 0 (confirms no dangling import of the deleted stub or `ContractsModule` DI break).

- [ ] **Step 7: Commit**

```bash
git add src/audit/audit.module.ts src/contracts/contracts.module.ts src/app.module.ts
git rm src/contracts/stubs/noop-audit-writer.service.ts
git commit -m "feat(wp01): wire real AuditService in place of the Noop stub"
```

---

### Task 4: `EventBusService` (real `IEventBus`)

**Files:**
- Create: `src/events/event-bus.service.ts`
- Test: `src/events/event-bus.service.spec.ts`

**Interfaces:**
- Consumes: `IEventBus`, `DomainEvent`, `DomainEventName` (`src/contracts/interfaces.ts`).
- Produces: `export class EventBusService implements IEventBus`:
  - `async emit<TPayload>(event: DomainEvent<TPayload>): Promise<void>`
  - `subscribe<TPayload = Record<string, unknown>>(eventName: DomainEventName, handler: (event: DomainEvent<TPayload>) => Promise<void> | void): void` — an extra method (not on `IEventBus`) that later modules (Notifications, Audit-on-events if needed) use to register listeners. Later tasks/subsystems depend on this exact name and signature.

- [ ] **Step 1: Write the failing tests**

```typescript
// src/events/event-bus.service.spec.ts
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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- event-bus.service.spec.ts`
Expected: FAIL — `Cannot find module './event-bus.service'`

- [ ] **Step 3: Implement `EventBusService`**

- Internal state: `Map<DomainEventName, Array<handler>>` for subscribers, and a bounded `Set<string>` (cap ~10,000, evict oldest on overflow) of seen `idempotencyKey`s.
- `emit()`: if `idempotencyKey` already in the seen set, return immediately. Otherwise add it to the set, then run every subscriber for `event.eventName` with `Promise.allSettled` (so one rejecting doesn't stop the others), and return.
- `subscribe()`: push the handler onto the array for that `eventName` (create the array if absent).

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- event-bus.service.spec.ts`
Expected: PASS (3/3)

- [ ] **Step 5: Commit**

```bash
git add src/events/event-bus.service.ts src/events/event-bus.service.spec.ts
git commit -m "feat(wp01): add in-process EventBusService with idempotent dispatch"
```

---

### Task 5: `EventsModule`

**Files:**
- Create: `src/events/events.module.ts`
- Modify: `src/app.module.ts`

**Interfaces:**
- Consumes: `EventBusService` (Task 4), `CONTRACTS_TOKENS.EVENT_BUS`.
- Produces: `EventsModule` — `@Global()`, provides both `EventBusService` (the concrete class, for modules that need `.subscribe()`) and `{ provide: CONTRACTS_TOKENS.EVENT_BUS, useExisting: EventBusService }`, exports both.

- [ ] **Step 1: Create `EventsModule`**

```typescript
// src/events/events.module.ts
import { Global, Module } from '@nestjs/common';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { EventBusService } from './event-bus.service';

@Global()
@Module({
  providers: [
    EventBusService,
    { provide: CONTRACTS_TOKENS.EVENT_BUS, useExisting: EventBusService },
  ],
  exports: [EventBusService, CONTRACTS_TOKENS.EVENT_BUS],
})
export class EventsModule {}
```

- [ ] **Step 2: Register in `AppModule`**

Add `EventsModule` to `src/app.module.ts`'s `imports`.

- [ ] **Step 3: Run the full suite and build**

Run: `npm test && npm run build`
Expected: both exit 0.

- [ ] **Step 4: Commit**

```bash
git add src/events/events.module.ts src/app.module.ts
git commit -m "feat(wp01): register EventsModule globally"
```

---

## Self-Review

**1. Spec coverage:** Phase 2's "Audit Service" and the `EventBus` half of "Deliverables" (DEVELOPER_1_IMPLEMENTATION_PLAN.md Phase 2) are both covered (Tasks 1–3 audit, Tasks 4–5 event bus). Notifications, Storage, and Documents are deliberately **out of scope** for this plan — see the Scope Check note below — and get their own plans.

**2. Step scan:** Every step names an exact file, signature, or command; no "handle edge cases" placeholders remain.

**3. Type consistency:** `EventBusService.subscribe(eventName: DomainEventName, handler: (event: DomainEvent<TPayload>) => Promise<void> | void)` is the one signature introduced for later tasks to depend on (Phase 2b's Notifications subsystem will call `eventBusService.subscribe('task.assigned', ...)`) — consistent across Tasks 4 and 5.

**4. Review Focus:** All five items above map directly to a test: idempotent audit write (Task 2, test 3), null actorId (Task 2, test 2), JSON round-trip (Task 2, test 1 — asserted via `objectContaining` on `previousValue`/`newValue`), idempotent event dispatch (Task 4, test 2), subscriber isolation (Task 4, test 3).

**5. Proportion:** Plan is similar in length to the spec section it implements (half a page of spec → 5 small tasks); no task's body re-derives logic the signature/tests already pin.

**Scope Check note:** Phase 2 as described in `DEVELOPER_1_IMPLEMENTATION_PLAN.md` bundles four fairly independent subsystems (Audit+EventBus, Notifications, Storage, Documents). Per the Scope Check, this plan covers **only** Audit+EventBus (the shared foundation the other three build on). Three follow-up plans are expected next:

- **Phase 2b — Notifications module** (depends on EventBusService.subscribe)
- **Phase 2c — S3 StorageService** (independent — needs `IStorageService` added to `src/contracts/interfaces.ts` first)
- **Phase 2d — Documents module** (depends on Storage + emits `document.approved` via EventBus, writes via AuditService)
