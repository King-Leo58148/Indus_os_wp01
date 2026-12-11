# Phase 2b: Notifications Module Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement the Notifications module — a real `INotificationPublisher` backed by a `notifications` table, REST endpoints for a user to list/read their notifications and mute categories, and the `EventBusService` subscriptions that turn Phase 2a's domain events into notifications + audit records.

**Architecture:** One new `@Global()` `NotificationsModule` providing `CONTRACTS_TOKENS.NOTIFICATION_PUBLISHER` (mirrors `AuditModule`/`EventsModule`). `NotificationsService` owns the `notifications` table and implements `INotificationPublisher.publish()` for direct cross-module calls (no idempotency key available at that call site). A separate `NotificationsEventSubscriber` registers one handler per `DomainEventName` on `EventBusService` at bootstrap and calls an internal `NotificationsService.publishFromEvent()` that additionally de-dupes durably (DB unique constraint, independent of `EventBusService`'s in-memory `Set` — see Phase 2 handoff gap #2) and writes an `IAuditWriter` record, satisfying the Phase 2 gate ("a simulated `task.assigned` event produces both a notification and an audit record"). Preferences reuse the existing `users.notification_preferences` JSON column (already present in `prisma/schema.prisma`), written only by `UsersService` per the single-table-owner convention, with `NotificationsController` delegating to it.

**Tech Stack:** NestJS, Prisma/PostgreSQL, Jest (unit tests construct services directly with hand-mocked `PrismaService`/dependencies — see `src/audit/audit.service.spec.ts`, `src/events/event-bus.service.spec.ts`).

**Spec:** `DEVELOPER_1_IMPLEMENTATION_PLAN.md` (Phase 2 section — Notification Service bullet and `GET/PATCH /api/v1/notifications...` endpoints), `AI_CONTEXT.md` §4 (Proposed Domain Events) and §5 (Pending Phases), `handoffs/PHASE_2_HANDOFF.md` (gaps #2 and #3), `src/contracts/interfaces.ts` (frozen `INotificationPublisher`, `NotificationInput`, `IEventBus`, `DomainEvent`).

## Global Constraints

- Only `NotificationsModule` writes to the `notifications` table; `UsersModule` remains the only writer of the `users` table (including `notification_preferences`) — `NotificationsController` delegates preference writes to `UsersService`, it does not touch `prisma.user` itself.
- Do not modify the frozen interfaces in `src/contracts/interfaces.ts` (`INotificationPublisher`, `NotificationInput`, `IEventBus`, `DomainEvent`, `DomainEventName`) — `NotificationInput` has no idempotency field, so idempotent event-driven creation is handled by an internal method outside that interface, not by changing it.
- All new DB columns/tables follow the existing naming convention: `@map("snake_case")` on fields, `@map("table_name")` on the model, UUID primary keys via `@default(uuid()) @db.Uuid`, `createdAt @default(now())`.
- All `/notifications*` endpoints require authentication (no `@Public()`); a user may only read/mutate their own notifications and preferences — scope by `req.user.userId`, never by a client-supplied user id.
- Per Phase 2 handoff gap #2: event-driven notification creation must be durably idempotent via a DB-level unique constraint, not reliant on `EventBusService`'s in-memory `seenIdempotencyKeys` Set alone.
- The mapping from `DomainEventName` to a notification's `category`/title/message (Task 4) is a policy default, not spec-mandated copy — pick any reasonable, defensible mapping once and keep it consistent; it is not required to exactly match Dev 2/3's eventual event payload shapes since none of those modules exist yet.
- Never commit secrets; no new env vars needed for this plan.
- `prisma migrate dev` cannot run non-interactively here — generate the SQL with `npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --script`, hand-write it into a new `prisma/migrations/<timestamp>_<name>/` folder, then apply with `npx prisma migrate deploy` (per `handoffs/PHASE_2_HANDOFF.md` §4).

## Review Focus

- Two deliveries of the same domain event (same `idempotencyKey`, e.g. an upstream retry) must create at most one `notifications` row even if `EventBusService`'s in-memory dedup Set were absent — the DB unique constraint is the real guarantee, not the bus.
- A recipient who has muted a category must get no `notifications` row for events/direct `publish()` calls in that category, while an unmuted category still creates one — a bug here silently breaks notifications instead of throwing, which a shallow "happy path" test shouldn't let through.
- `PATCH /notifications/:id/read` on an id that exists but belongs to another user must behave like "not found" (404), never update another user's row and never confirm the id exists via a different status code.
- `GET /notifications?pageSize=100000` (or any oversized value) must be clamped/rejected, not attempt to load the whole table — `pageSize` must have an enforced upper bound.
- One domain-event subscriber throwing a real (non-duplicate) error must not stop other subscribers for the same event, and must not be silently swallowed as if the notification succeeded — `EventBusService.emit()` already isolates subscribers via `Promise.allSettled` and logs rejections (`src/events/event-bus.service.ts`), but `NotificationsEventSubscriber`'s own handler must let a genuine DB error propagate (reject) rather than catching everything indiscriminately.

---

### Task 1: `Notification` Prisma model

**Files:**
- Modify: `prisma/schema.prisma`

**Interfaces:**
- Consumes: none (new model).
- Produces: Prisma model `Notification` → table `notifications`; Prisma enum `NotificationCategory` with members `TASK_ASSIGNED | DEADLINE_REMINDER | PROJECT_UPDATE | REVIEW_REQUEST | APPROVAL_REQUEST | QA_RESULT | ANNOUNCEMENT | SYSTEM_ALERT` (matching `NotificationInput['category']` in `src/contracts/interfaces.ts`); `User.notifications Notification[]` relation.

- [ ] **Step 1: Add the enum and model**

```prisma
enum NotificationCategory {
  TASK_ASSIGNED
  DEADLINE_REMINDER
  PROJECT_UPDATE
  REVIEW_REQUEST
  APPROVAL_REQUEST
  QA_RESULT
  ANNOUNCEMENT
  SYSTEM_ALERT
}

model Notification {
  id              String               @id @default(uuid()) @db.Uuid
  recipientUserId String               @map("recipient_user_id") @db.Uuid
  category        NotificationCategory
  title           String
  message         String
  referenceEntity String?              @map("reference_entity")
  referenceId     String?              @map("reference_id")
  isRead          Boolean              @default(false) @map("is_read")
  readAt          DateTime?            @map("read_at")
  idempotencyKey  String?              @unique @map("idempotency_key")
  createdAt       DateTime             @default(now()) @map("created_at")

  recipient User @relation(fields: [recipientUserId], references: [id], onDelete: Cascade)

  @@index([recipientUserId, isRead])
  @@map("notifications")
}
```

Add `notifications Notification[]` to the `sessions`/`userRoles`/`mfaMethods` relation block of `model User`.

- [ ] **Step 2: Generate the migration SQL**

Run: `npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --script > /tmp/notifications.sql`
Hand-write the output into `prisma/migrations/<timestamp>_add_notifications/migration.sql` (per Global Constraints — `prisma migrate dev` is non-interactive-incompatible in this environment).

- [ ] **Step 3: Apply and regenerate the client**

Run: `npx prisma migrate deploy && npm run prisma:generate`
Expected: migration applies cleanly; `node_modules/.prisma/client` exposes `prisma.notification` and `NotificationCategory`.

- [ ] **Step 4: Commit**

```bash
git add prisma/schema.prisma prisma/migrations
git commit -m "feat(wp01): add notifications table and NotificationCategory enum"
```

---

### Task 2: `NotificationsService` — publish, list, mark read

**Files:**
- Create: `src/notifications/notifications.service.ts`
- Create: `src/notifications/dto/notifications.dto.ts`
- Test: `src/notifications/notifications.service.spec.ts`

**Interfaces:**
- Consumes: `PrismaService` (`src/prisma/prisma.service.ts`), `NotificationInput`/`INotificationPublisher` (`src/contracts/interfaces.ts`).
- Produces: `NotificationsService implements INotificationPublisher` with:
  - `publish(input: NotificationInput): Promise<void>`
  - `findForUser(userId: string, query: ListNotificationsQueryDto): Promise<{ items: NotificationView[]; total: number; page: number; pageSize: number }>`
  - `markRead(userId: string, notificationId: string): Promise<void>`
  - `NotificationView = { id: string; category: NotificationCategory; title: string; message: string; referenceEntity: string | null; referenceId: string | null; isRead: boolean; createdAt: Date }`
  - DTOs: `ListNotificationsQueryDto { page?: number; pageSize?: number; unreadOnly?: boolean }`

- [ ] **Step 1: Write `ListNotificationsQueryDto`**

```typescript
// src/notifications/dto/notifications.dto.ts
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, Max, Min } from 'class-validator';

export class ListNotificationsQueryDto {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number = 20;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  unreadOnly?: boolean;
}
```

- [ ] **Step 2: Write the failing tests**

```typescript
// src/notifications/notifications.service.spec.ts
describe('NotificationsService.publish', () => {
  it('creates a notifications row for the given recipient and category', async () => { /* mockPrisma.notification.create resolves; assert called with recipientUserId, category, title, message */ });
});

describe('NotificationsService.findForUser', () => {
  it('scopes results to the given userId and paginates with page/pageSize', async () => { /* assert prisma.notification.findMany called with where: { recipientUserId: userId }, skip, take */ });
  it('filters to unread only when unreadOnly is true', async () => { /* assert where includes isRead: false */ });
});

describe('NotificationsService.markRead', () => {
  it('sets isRead and readAt for a notification owned by the user', async () => { /* mockPrisma.notification.updateMany resolves { count: 1 }; no throw */ });
  it('throws NotFoundException when the notification does not exist or belongs to another user', async () => { /* mockPrisma.notification.updateMany resolves { count: 0 }; expect rejects NotFoundException */ });
});
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `npm test -- notifications.service.spec.ts`
Expected: FAIL with "NotificationsService is not defined" / module not found.

- [ ] **Step 4: Implement `NotificationsService`**

```typescript
// src/notifications/notifications.service.ts
@Injectable()
export class NotificationsService implements INotificationPublisher {
  constructor(private readonly prisma: PrismaService) {}

  async publish(input: NotificationInput): Promise<void> { /* see below */ }
  async findForUser(userId: string, query: ListNotificationsQueryDto) { /* see below */ }
  async markRead(userId: string, notificationId: string): Promise<void> { /* see below */ }
}
```

`publish()`: `this.prisma.notification.create({ data: { recipientUserId: input.recipientUserId, category: input.category, title: input.title, message: input.message, referenceEntity: input.referenceEntity ?? null, referenceId: input.referenceId ?? null } })`.

`findForUser()`: build `where: { recipientUserId: userId, ...(query.unreadOnly ? { isRead: false } : {}) }`; run `prisma.notification.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize })` and `prisma.notification.count({ where })` (use `Promise.all`); return `{ items, total, page, pageSize }` with `page`/`pageSize` defaulted via the DTO's defaults.

`markRead()`: `const { count } = await this.prisma.notification.updateMany({ where: { id: notificationId, recipientUserId: userId }, data: { isRead: true, readAt: new Date() } }); if (count === 0) throw new NotFoundException('Notification not found');` — `updateMany` with a compound `where` is what makes "not found" and "not yours" indistinguishable to the caller (Review Focus item 3).

- [ ] **Step 5: Run tests to verify they pass**

Run: `npm test -- notifications.service.spec.ts`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/notifications/notifications.service.ts src/notifications/dto/notifications.dto.ts src/notifications/notifications.service.spec.ts
git commit -m "feat(wp01): add NotificationsService (publish, list, mark read)"
```

---

### Task 3: `NotificationsModule` + `NotificationsController` — REST endpoints

**Files:**
- Create: `src/notifications/notifications.module.ts`
- Create: `src/notifications/notifications.controller.ts`
- Modify: `src/app.module.ts`
- Test: `src/notifications/notifications.controller.spec.ts`

**Interfaces:**
- Consumes: `NotificationsService` (Task 2), `AuthenticatedUser` (`src/rbac/auth-user.interface.ts`), `CONTRACTS_TOKENS` (`src/contracts/tokens.ts`).
- Produces: `GET /api/v1/notifications`, `PATCH /api/v1/notifications/:id/read`; `NotificationsModule` exporting `NotificationsService` and binding `CONTRACTS_TOKENS.NOTIFICATION_PUBLISHER`.

- [ ] **Step 1: Write the failing controller test**

```typescript
// src/notifications/notifications.controller.spec.ts
describe('NotificationsController', () => {
  it('getAll calls service.findForUser with the authenticated user id and query', async () => { /* construct controller with mocked NotificationsService; call getAll(reqWithUser, query); assert findForUser called with (req.user.userId, query) */ });
  it('markRead calls service.markRead with the authenticated user id and param id', async () => { /* assert markRead called with (req.user.userId, id) */ });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- notifications.controller.spec.ts`
Expected: FAIL with "NotificationsController is not defined".

- [ ] **Step 3: Implement `NotificationsController`**

```typescript
@ApiTags('Notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Get()
  @ApiOperation({ summary: 'List the authenticated user\'s notifications' })
  getAll(@Req() req: Request & { user: AuthenticatedUser }, @Query() query: ListNotificationsQueryDto) {
    return this.notificationsService.findForUser(req.user.userId, query);
  }

  @Patch(':id/read')
  @ApiOperation({ summary: 'Mark a notification as read' })
  markRead(@Req() req: Request & { user: AuthenticatedUser }, @Param('id', ParseUUIDPipe) id: string) {
    return this.notificationsService.markRead(req.user.userId, id).then(() => ({ success: true }));
  }
}
```

(`PATCH /notifications/preferences` is added in Task 5, on this same controller.)

- [ ] **Step 4: Implement `NotificationsModule`**

```typescript
@Global()
@Module({
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    { provide: CONTRACTS_TOKENS.NOTIFICATION_PUBLISHER, useExisting: NotificationsService },
  ],
  exports: [NotificationsService, CONTRACTS_TOKENS.NOTIFICATION_PUBLISHER],
})
export class NotificationsModule {}
```

- [ ] **Step 5: Register in `AppModule`**

Add `NotificationsModule` to `src/app.module.ts`'s `imports` array (alongside `UsersModule`).

- [ ] **Step 6: Run tests to verify they pass**

Run: `npm test -- notifications.controller.spec.ts`
Expected: PASS

- [ ] **Step 7: Commit**

```bash
git add src/notifications/notifications.module.ts src/notifications/notifications.controller.ts src/notifications/notifications.controller.spec.ts src/app.module.ts
git commit -m "feat(wp01): wire NotificationsModule and GET/PATCH /notifications endpoints"
```

---

### Task 4: Event-driven notifications — durable idempotency + audit

**Files:**
- Create: `src/notifications/notifications-event.subscriber.ts`
- Modify: `src/notifications/notifications.service.ts` (add `publishFromEvent`)
- Modify: `src/notifications/notifications.module.ts` (register subscriber, import `AuditModule`-provided token)
- Test: `src/notifications/notifications.service.spec.ts` (add cases), `src/notifications/notifications-event.subscriber.spec.ts`

**Interfaces:**
- Consumes: `EventBusService.subscribe<TPayload>(eventName: DomainEventName, handler: (event: DomainEvent<TPayload>) => Promise<void> | void): void` (`src/events/event-bus.service.ts`), `CONTRACTS_TOKENS.AUDIT_WRITER` / `IAuditWriter` (`src/contracts/interfaces.ts`), `NotificationsService` (Task 2/3).
- Produces: `NotificationsService.publishFromEvent(event: DomainEvent, mapping: { category: NotificationCategory; title: string; message: string }): Promise<void>`; `EVENT_NOTIFICATION_MAP: Record<DomainEventName, (event: DomainEvent) => { category: NotificationCategory; title: string; message: string }>` exported from `notifications-event.subscriber.ts`.

- [ ] **Step 1: Write the failing tests for `publishFromEvent`**

```typescript
// added to src/notifications/notifications.service.spec.ts
describe('NotificationsService.publishFromEvent', () => {
  it('creates a notification with the event idempotencyKey and writes an audit record', async () => {
    // mockPrisma.notification.create resolves {}; mockAuditWriter.write resolves
    // call publishFromEvent(event, { category: 'TASK_ASSIGNED', title: 't', message: 'm' })
    // assert prisma.notification.create called with data.idempotencyKey === event.idempotencyKey
    // assert auditWriter.write called with actionType 'NOTIFICATION_CREATED', affectedRecordId: event.recordId, correlationId: event.correlationId
  });

  it('swallows a duplicate idempotencyKey (P2002) without writing audit or throwing', async () => {
    // mockPrisma.notification.create rejects uniqueConstraintError() (reuse helper pattern from audit.service.spec.ts)
    // assert auditWriter.write NOT called; publishFromEvent resolves without throwing
  });

  it('rethrows a non-duplicate database error', async () => {
    // mockPrisma.notification.create rejects new Error('connection lost')
    // expect publishFromEvent(...) to reject
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- notifications.service.spec.ts`
Expected: FAIL with "publishFromEvent is not a function".

- [ ] **Step 3: Implement `publishFromEvent` in `NotificationsService`**

Inject `@Inject(CONTRACTS_TOKENS.AUDIT_WRITER) private readonly auditWriter: IAuditWriter` in the constructor.

```typescript
async publishFromEvent(
  event: DomainEvent,
  mapping: { category: NotificationCategory; title: string; message: string },
): Promise<void> {
  try {
    await this.prisma.notification.create({
      data: {
        recipientUserId: event.actorId,
        category: mapping.category,
        title: mapping.title,
        message: mapping.message,
        referenceEntity: event.eventName,
        referenceId: event.recordId,
        idempotencyKey: event.idempotencyKey,
      },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return;
    }
    throw err;
  }

  await this.auditWriter.write({
    actorId: event.actorId,
    actionType: 'NOTIFICATION_CREATED',
    affectedEntity: 'notifications',
    affectedRecordId: event.recordId,
    newValue: { category: mapping.category, eventName: event.eventName },
    result: 'SUCCESS',
    correlationId: event.correlationId,
  });
}
```

One line on the recipient choice the spec/interfaces don't pin: this task routes the notification to `event.actorId` (the actor who triggered the event) only as the Phase 2b placeholder recipient — real per-event recipient resolution (e.g. a task's *assignee*, not its *assigner*) depends on Dev 2's `IEmployeeDirectoryPort`/task data and is explicitly out of scope until Dev 2 integrates (Phase 4).

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- notifications.service.spec.ts`
Expected: PASS

- [ ] **Step 5: Write the failing subscriber test**

```typescript
// src/notifications/notifications-event.subscriber.spec.ts
describe('registerNotificationSubscriptions', () => {
  it('subscribes a handler for every DomainEventName and forwards to publishFromEvent with the mapped category', async () => {
    // const mockEventBus = { subscribe: jest.fn() };
    // const mockNotifications = { publishFromEvent: jest.fn() };
    // registerNotificationSubscriptions(mockEventBus as never, mockNotifications as never);
    // assert mockEventBus.subscribe called once per DomainEventName (8 calls)
    // invoke the captured 'task.assigned' handler with a sample DomainEvent
    // assert mockNotifications.publishFromEvent called with (event, { category: 'TASK_ASSIGNED', ... })
  });
});
```

- [ ] **Step 6: Run test to verify it fails**

Run: `npm test -- notifications-event.subscriber.spec.ts`
Expected: FAIL with "registerNotificationSubscriptions is not defined".

- [ ] **Step 7: Implement `notifications-event.subscriber.ts`**

```typescript
export const EVENT_NOTIFICATION_MAP: Record<DomainEventName, (event: DomainEvent) => { category: NotificationCategory; title: string; message: string }> = {
  'task.assigned': (e) => ({ category: NotificationCategory.TASK_ASSIGNED, title: 'New task assigned', message: `Task ${e.recordId} was assigned to you.` }),
  'task.submitted': (e) => ({ category: NotificationCategory.REVIEW_REQUEST, title: 'Task submitted for review', message: `Task ${e.recordId} is awaiting your review.` }),
  'task.reviewed': (e) => ({ category: NotificationCategory.PROJECT_UPDATE, title: 'Task review completed', message: `Task ${e.recordId} has been reviewed.` }),
  'task.qa_requested': (e) => ({ category: NotificationCategory.APPROVAL_REQUEST, title: 'QA requested', message: `Task ${e.recordId} needs QA.` }),
  'qa.completed': (e) => ({ category: NotificationCategory.QA_RESULT, title: 'QA completed', message: `QA finished for task ${e.recordId}.` }),
  'task.completed': (e) => ({ category: NotificationCategory.PROJECT_UPDATE, title: 'Task completed', message: `Task ${e.recordId} was completed.` }),
  'document.approved': (e) => ({ category: NotificationCategory.PROJECT_UPDATE, title: 'Document approved', message: `Document ${e.recordId} was approved.` }),
  'github.pull_request.updated': (e) => ({ category: NotificationCategory.PROJECT_UPDATE, title: 'Pull request updated', message: `Pull request ${e.recordId} was updated.` }),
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
```

- [ ] **Step 8: Call it from `NotificationsModule`**

In `NotificationsModule`, implement `OnModuleInit`: inject `EventBusService` and `NotificationsService`, call `registerNotificationSubscriptions(this.eventBus, this.notifications)` in `onModuleInit()`. Import `AuditModule` is not required (it's `@Global()`, already exports the token app-wide).

- [ ] **Step 9: Run tests to verify they pass**

Run: `npm test -- notifications-event.subscriber.spec.ts`
Expected: PASS

- [ ] **Step 10: Commit**

```bash
git add src/notifications/notifications.service.ts src/notifications/notifications-event.subscriber.ts src/notifications/notifications.module.ts src/notifications/notifications.service.spec.ts src/notifications/notifications-event.subscriber.spec.ts
git commit -m "feat(wp01): subscribe NotificationsService to domain events with durable idempotency + audit"
```

---

### Task 5: Notification preferences (mute categories)

**Files:**
- Modify: `src/users/users.service.ts` (add `updateNotificationPreferences`)
- Modify: `src/notifications/notifications.controller.ts` (add `PATCH /notifications/preferences`)
- Modify: `src/notifications/notifications.module.ts` (import `UsersModule`)
- Modify: `src/notifications/notifications.service.ts` (mute check in `publish` and `publishFromEvent`)
- Create: `src/notifications/dto/notifications.dto.ts` → add `NotificationPreferencesDto`
- Test: `src/users/users.service.spec.ts` (add case), `src/notifications/notifications.service.spec.ts` (add cases)

**Interfaces:**
- Consumes: `UsersService` (`src/users/users.service.ts`, exported by `UsersModule`), existing `User.notificationPreferences: Json` column.
- Produces: `UsersService.updateNotificationPreferences(userId: string, dto: NotificationPreferencesDto): Promise<{ mutedCategories: NotificationCategory[] }>`; `NotificationPreferencesDto { mutedCategories: NotificationCategory[] }`; `PATCH /api/v1/notifications/preferences`.

- [ ] **Step 1: Write `NotificationPreferencesDto`**

```typescript
// added to src/notifications/dto/notifications.dto.ts
export class NotificationPreferencesDto {
  @ApiProperty({ enum: NotificationCategory, isArray: true })
  @IsArray()
  @IsEnum(NotificationCategory, { each: true })
  mutedCategories: NotificationCategory[];
}
```

- [ ] **Step 2: Write the failing test for `UsersService.updateNotificationPreferences`**

```typescript
// added to src/users/users.service.spec.ts
describe('UsersService.updateNotificationPreferences', () => {
  it('persists mutedCategories into the user.notification_preferences JSON column', async () => {
    // mockPrisma.user.update resolves { notificationPreferences: { mutedCategories: ['ANNOUNCEMENT'] } }
    // call updateNotificationPreferences(userId, { mutedCategories: ['ANNOUNCEMENT'] })
    // assert prisma.user.update called with where: { id: userId }, data: { notificationPreferences: { mutedCategories: ['ANNOUNCEMENT'] } }
    // assert return value === { mutedCategories: ['ANNOUNCEMENT'] }
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npm test -- users.service.spec.ts`
Expected: FAIL with "updateNotificationPreferences is not a function".

- [ ] **Step 4: Implement `UsersService.updateNotificationPreferences`**

```typescript
async updateNotificationPreferences(
  userId: string,
  dto: NotificationPreferencesDto,
): Promise<{ mutedCategories: NotificationCategory[] }> {
  const user = await this.prisma.user.update({
    where: { id: userId },
    data: { notificationPreferences: { mutedCategories: dto.mutedCategories } },
  });
  return user.notificationPreferences as { mutedCategories: NotificationCategory[] };
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npm test -- users.service.spec.ts`
Expected: PASS

- [ ] **Step 6: Write the failing mute-check tests on `NotificationsService`**

```typescript
// added to src/notifications/notifications.service.spec.ts
describe('mute preferences', () => {
  it('publish() does not create a row when the recipient has muted that category', async () => {
    // mockPrisma.user.findUnique resolves { notificationPreferences: { mutedCategories: ['ANNOUNCEMENT'] } }
    // call publish({ recipientUserId, category: 'ANNOUNCEMENT', title, message })
    // assert prisma.notification.create NOT called
  });
  it('publish() creates a row when the category is not muted', async () => {
    // mockPrisma.user.findUnique resolves { notificationPreferences: {} }
    // call publish({ recipientUserId, category: 'TASK_ASSIGNED', title, message })
    // assert prisma.notification.create called
  });
  it('publishFromEvent() does not create a row or write audit when the recipient has muted that category', async () => {
    // mockPrisma.user.findUnique resolves { notificationPreferences: { mutedCategories: ['TASK_ASSIGNED'] } }
    // call publishFromEvent(event, { category: 'TASK_ASSIGNED', ... })
    // assert prisma.notification.create NOT called and auditWriter.write NOT called
  });
});
```

- [ ] **Step 7: Run tests to verify they fail**

Run: `npm test -- notifications.service.spec.ts`
Expected: FAIL (mute cases not yet handled — `create` is called regardless of preferences).

- [ ] **Step 8: Implement the mute check**

Add a private helper to `NotificationsService`:

```typescript
private async isMuted(userId: string, category: NotificationCategory): Promise<boolean> {
  const user = await this.prisma.user.findUnique({ where: { id: userId } });
  const prefs = (user?.notificationPreferences ?? {}) as { mutedCategories?: NotificationCategory[] };
  return (prefs.mutedCategories ?? []).includes(category);
}
```

Call `if (await this.isMuted(input.recipientUserId, input.category)) return;` as the first line of `publish()`, and `if (await this.isMuted(event.actorId, mapping.category)) return;` as the first line of `publishFromEvent()` (before the `prisma.notification.create` call in each).

- [ ] **Step 9: Run tests to verify they pass**

Run: `npm test -- notifications.service.spec.ts`
Expected: PASS

- [ ] **Step 10: Add the controller endpoint**

```typescript
// added to src/notifications/notifications.controller.ts
@Patch('preferences')
@ApiOperation({ summary: 'Mute/unmute notification categories' })
updatePreferences(
  @Req() req: Request & { user: AuthenticatedUser },
  @Body() dto: NotificationPreferencesDto,
) {
  return this.usersService.updateNotificationPreferences(req.user.userId, dto);
}
```

Inject `UsersService` into `NotificationsController`'s constructor; add `UsersModule` to `NotificationsModule`'s `imports`.

**Note:** register this route before `@Get(':id')`-shaped routes if any are added later — not an issue yet since `GET /notifications` has no `:id` param route, but keep `preferences` as a literal path segment, not a param, to avoid future collision with a notification-by-id route.

- [ ] **Step 11: Run the full test suite**

Run: `npm test`
Expected: PASS (all existing + new tests)

- [ ] **Step 12: Commit**

```bash
git add src/users/users.service.ts src/users/users.service.spec.ts src/notifications/
git commit -m "feat(wp01): add notification category mute preferences"
```
