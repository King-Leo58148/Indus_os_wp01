# Indus OS — Developer 1 Handoff: Phase 2 (In Progress)

**Work Package:** `WP-01: Core Infrastructure, Identity and Governance`
**Status:** Phase 2a complete (PR open, not yet merged) — Phase 2b/2c/2d not started
**Date:** 2026-12-11

This handoff exists so work can resume in a fresh session/window without re-deriving context. Phase 1's handoff is at [PHASE_1_HANDOFF.md](./PHASE_1_HANDOFF.md) (complete, all endpoints verified).

---

## 1. Where things stand right now

Phase 2 (per `DEVELOPER_1_IMPLEMENTATION_PLAN.md`) bundles four fairly independent subsystems: **Audit+EventBus, Notifications, Storage, Documents**. Rather than one branch, each is its own plan/branch/PR.

| Sub-phase | Scope | Status |
|---|---|---|
| **2a** | `audit_events` table, DB-backed idempotent `AuditService`, in-process `EventBusService` | ✅ Implemented, reviewed, fixed — **PR open, awaiting merge** |
| **2b** | Notifications module (subscribes to `EventBusService`) | Not started — no plan written yet |
| **2c** | S3 `StorageService` (needs `IStorageService` added to `src/contracts/interfaces.ts` first — doesn't exist yet) | Not started |
| **2d** | Documents module (depends on 2c + emits `document.approved` via EventBus) | Not started |

### Open pull requests
- **[PR #1](https://github.com/King-Leo58148/Indus_os_wp01/pull/1)** — `docs: setup guide and Postman testing walkthrough` (README rewrite). Not yet merged.
- **[PR #2](https://github.com/King-Leo58148/Indus_os_wp01/pull/2)** — `feat(wp01): Phase 2a — EventBus + DB-backed AuditService`. Not yet merged. Has one open question in its description for the reviewer (see below).

**First thing to do in a new session:** check whether PR #1 and #2 have been merged; if not, that's likely the first task (review/merge, or address any review feedback).

---

## 2. What Phase 2a actually built

- **`audit_events` table** (`prisma/schema.prisma`, two migrations: `add_audit_events`, `audit_events_correlation_unique`) — replaces the in-memory `NoopAuditWriterService` stub with `src/audit/audit.service.ts`, a real `IAuditWriter` that writes to Postgres.
  - Idempotent via a **DB-level** `@@unique([correlationId, actionType])` constraint (not an app-level check — a prior `findFirst`-then-`create` approach was a TOCTOU race, caught in review and fixed).
  - No existing call site changed — `auth.service.ts` / `users.service.ts` already coded against the `IAuditWriter` interface.
- **`EventBusService`** (`src/events/event-bus.service.ts`) — real `IEventBus`, in-process pub/sub:
  - `emit(event)` — idempotent per `idempotencyKey` (in-memory `Set`, capped at 10,000, oldest evicted), dispatches to all subscribers via `Promise.allSettled` so one failing/throwing subscriber never blocks the others, and logs every failure.
  - `subscribe(eventName, handler)` — **not** part of the frozen `IEventBus` interface, but the method later subsystems (Notifications) are meant to call to register listeners. Exact signature: `subscribe<TPayload = Record<string, unknown>>(eventName: DomainEventName, handler: (event: DomainEvent<TPayload>) => Promise<void> | void): void`.
- Both wired as `@Global()` Nest modules (`src/audit/audit.module.ts`, `src/events/events.module.ts`), registered in `src/app.module.ts`.

**Plan doc (full detail, task-by-task):** `docs/superpowers/plans/2026-12-11-phase2-eventbus-audit.md` — use this as the template for writing the 2b/2c/2d plans (same header format, Review Focus section, task structure).

---

## 3. Known gaps / deliberate deferrals (don't rediscover these — decide, don't re-investigate)

1. **Audit write failures can now surface as 500s on previously-reliable flows.** The Noop stub never threw; the real `AuditService` can (DB error). None of `auth.service.ts`'s or `users.service.ts`'s ~9 `auditWriter.write(...)` call sites changed, so a transient audit-table failure now turns an otherwise-successful logout/invite/status-change/etc. into a 500 *after* the main effect already committed (e.g. the session is already revoked). **This was deliberately left unfixed** — fixing it needs either (a) adding transaction support to the frozen `IAuditWriter` interface, or (b) wrapping every call site in try/catch-and-log. Both are a design decision, not a drive-by fix. **Decide this before Phase 2b adds more call sites that depend on `IAuditWriter`.**
2. **EventBus's in-memory idempotency `Set` is not durable** — a process restart or running multiple instances loses dedup state. Acceptable for this in-process MVP bus; Phase 2b's Notifications module should add its *own* durable dedup (e.g. a unique constraint on `notifications.idempotency_key`), not rely on the bus alone.
3. **No existing caller passes `correlationId`** to `auditWriter.write()` yet, so the audit dedup path is currently unexercised in production code (only in tests). Phase 2b/2d callers should start passing it for operations where retries are possible.
4. **`correlationId`/`idempotencyKey` convention mismatch**: `AuditService` dedups on `(correlationId, actionType)`; `EventBusService` dedups on a *global* `idempotencyKey` not scoped by `eventName`. Keep this in mind when generating keys for new events — a key unique only within one event type could collide across event names.
5. **Postman collection still has no saved request for `POST /auth/mfa/enroll`** (noted since Phase 1, still true).

---

## 4. Setup / how to run (unchanged from Phase 1 — see also the main [README.md](../README.md))

```powershell
npm install
npm run prisma:generate
npm run prisma:migrate   # or: npx prisma migrate deploy (non-interactive)
npm run prisma:seed
npm run start:dev
```

**Windows/Prisma gotcha hit this session:** if a previous `npm run start:dev` process is still running, `prisma generate`'s rename of the native query-engine binary fails with `EPERM`. This is harmless *if* `node_modules/.prisma/client/index.js`/`index.d.ts` were already rewritten before the failure (check their mtime) — the old engine binary still works with the new schema. If types look stale, stop any running dev-server node processes first, then regenerate.

**`prisma migrate dev` cannot run non-interactively** in this environment (Claude Code's sandboxed shell) — it errors with "non-interactive... not supported". Workaround used this session: generate the raw SQL with `npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --script`, hand-write it into a new `prisma/migrations/<timestamp>_<name>/migration.sql` folder, then apply with `npx prisma migrate deploy` (which doesn't prompt).

---

## 5. Branching convention in use (per project owner's instructions)

- Team-facing code/doc changes → short-lived feature branch → PR → review → merge. **Never push straight to `main`.**
- The repo owner's own personal/planning notes (deadline rewrites, scratch docs) go on `personal/leo-handoff-notes` (local-only, never pushed) — not relevant to a teammate picking this up, but don't be surprised if that branch exists locally.
- This handoff doc itself follows the team-facing convention: it's on its own branch/PR, not direct-to-main.

---

## 6. Suggested next steps for a new session

1. Check PR #1 and #2 status (merged? review comments to address?).
2. Decide on gap #1 above (audit write failure handling) before building more on top of `IAuditWriter`.
3. Write the Phase 2b plan (Notifications module) with `superpowers:writing-plans`, using `docs/superpowers/plans/2026-12-11-phase2-eventbus-audit.md` as the template. It will need: `notifications` table, `INotificationPublisher` implementation subscribing to `EventBusService` via `subscribe('task.assigned', ...)` etc., and the `GET/PATCH /api/v1/notifications...` endpoints.
4. Phase 2c (Storage) needs `IStorageService` added to `src/contracts/interfaces.ts` first (doesn't exist yet — only the DI token `CONTRACTS_TOKENS.STORAGE_SERVICE` does).
