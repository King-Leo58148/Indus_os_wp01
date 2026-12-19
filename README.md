# Indus OS backend: WP-01 (Core Infrastructure, Identity and Governance) and the Indus PM tasks module

One NestJS modular monolith (TypeScript, Prisma 5, PostgreSQL, Jest). It holds:
- **WP-01 (Developer 1):** platform foundation, identity/auth, sessions, RBAC/scope guards, notifications, documents, audit, webhooks, reporting counts, search, communication.
- **Indus PM tasks module (Developer 2):** Indus PM is the internal project and workflow platform for Indus Dynamics (PRD, document 01). The tasks module (`src/tasks/`, with project access and the minimum project endpoints in `src/projects/`) covers tasks, status transitions, cancel and reopen, assignments with history, reviews, approvals, gate rules and gate skips. See §8 to §12.
- **Product portfolio core (Developer 3):** scoped product create/read/update APIs and persistence. Product modules, roadmaps, engineering integration, QA, releases and reports remain follow-on work.

This README covers everything needed to get the service running locally and to test it through Postman. **Keep this file up to date — whenever a new endpoint or Postman request is added, update the relevant section below.**

---

## 1. Prerequisites

- Node.js 18+ and npm
- A PostgreSQL database (local Postgres, or a Neon/hosted dev branch)
- [Postman](https://www.postman.com/) (desktop app or [Postman CLI](https://learning.postman.com/docs/postman-cli/postman-cli-overview/)) for API testing

---

## 2. Setup

1. **Install dependencies**
   ```powershell
   npm install
   ```

2. **Configure environment** — copy `.env.example` to `.env` and fill in `DATABASE_URL` and `JWT_SECRET`. Never commit `.env`.
   Variables in `.env.example` (names only): `NODE_ENV`, `PORT`, `API_PREFIX`, `DATABASE_URL`, `JWT_SECRET`, `JWT_ACCESS_TTL_SECONDS`, `JWT_REFRESH_TTL_SECONDS`, `MAX_FAILED_LOGIN_ATTEMPTS`, `LOCKOUT_DURATION_MINUTES`, `PASSWORD_RESET_TTL_MINUTES`, `INVITATION_TTL_HOURS`, `EMAIL_PROVIDER`, `BREVO_API_KEY`, `EMAIL_FROM`, `STORAGE_PROVIDER`, `STORAGE_LOCAL_DIR`, `STORAGE_MAX_FILE_SIZE_MB`, `STORAGE_ALLOWED_MIME_TYPES`, `GITHUB_WEBHOOK_SECRET`. `API_PREFIX` defaults to `api/v1`.
   ```powershell
   Copy-Item .env.example .env
   ```

3. **Generate the Prisma client, run migrations, and seed the database**
   ```powershell
   npm run prisma:generate
   npm run prisma:migrate
   npm run prisma:seed
   ```
   The seed script creates:
   - Default permissions (`users:view`, `users:invite`, `users:manage`, `documents:*`, `admin:health`, `admin:settings`) plus the Identity/Org/Audit/Notifications/Webhooks/Reporting catalog from `Indus_PM_05_Permissions_Matrix.txt` (`role.read`/`role.manage`, `audit.read`/`audit.export`, `webhook.*`, `report.*`, etc. — see `src/rbac/identity-permissions.ts`; `department.*` is intentionally not here, see note below)
   - Four roles: `SUPER_ADMIN` and `MANAGER` (privileged — MFA required), `EMPLOYEE` and `VIEWER` (standard, no MFA required by default)
   - One seeded admin user: `admin@indus-os.local` / `IndusAdmin!2026` (override with `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` env vars before seeding if you want different credentials)
   - For the Projects/Tasks module's own grants (`project.*`, `task.*`, `workflow.*`, etc.), also run `npx ts-node prisma/seed-access.ts` and `npx ts-node prisma/seed-tasks.ts` after the main seed.
   - `seed-tasks.ts` adds the organisation, the task types (Feature, Bug, Task, Release), the default workflow with its statuses, and the transition rules. Both scripts only add what is missing, so they are safe to run again; run `seed-tasks.ts` again after a migration that adds transition rules.
   - `npm run prisma:migrate` runs `prisma migrate dev`, which can create a new migration when `schema.prisma` has changed. To apply the existing migrations only, use `npx prisma migrate deploy` (what CI runs).

4. **Run the dev server**
   ```powershell
   npm run start:dev
   ```
   - Health check: `GET http://localhost:3000/api/v1/health`
   - Swagger/OpenAPI docs: `http://localhost:3000/api/docs`

---

## 3. Current API surface

All routes are prefixed `/api/v1`.

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | Public liveness check |
| POST | `/auth/login` | `{ identifier, password, rememberDevice?, deviceName? }`. Returns `accessToken` directly for non-privileged users with no MFA enabled, or `{ mfaRequired: true, mfaChallengeToken }` for privileged/MFA-enrolled users |
| POST | `/auth/mfa/enroll` | Requires a valid `mfaChallengeToken` (only issued to privileged or already-MFA-enrolled users at login) — generates a TOTP secret + `otpauthUrl` |
| POST | `/auth/mfa/verify` | `{ mfaChallengeToken, code }` — completes login, returns `accessToken` |
| POST | `/auth/logout` | Revokes the current session |
| POST | `/auth/password-reset/request` | Logs a reset token via the console email adapter (see §5) |
| POST | `/auth/password-reset/confirm` | `{ token, password }` |
| POST | `/auth/activate` | `{ token, password, acceptPolicy }` — activates an invited account |
| GET | `/users/me` | Requires `Authorization: Bearer <accessToken>` |
| POST | `/users/invitations` | Requires `users:invite` permission — `{ email, fullName, roleName?, scopeDivision?, employeeId? }` |
| PATCH | `/users/:id/status` | Requires `users:manage` — activate/suspend/archive |
| DELETE | `/users/:id/sessions/:sessionId` | Revoke a session (self, or `users:manage`) |
| GET | `/products` | Requires `product.read` — cursor-paginated, filtered to the caller's division scope |
| POST | `/products` | Requires `product.create` — creates a product with reference, owner, division, status, stage and version; supports `Idempotency-Key` |
| GET | `/products/:id` | Requires `product.read` — returns only products visible in the caller's division scope |
| PATCH | `/products/:id` | Requires `product.update` — updates product metadata; cannot move a product outside the caller's scope |
| GET | `/products/:id/modules` | Requires `product.read` — lists active modules in position order |
| POST | `/products/:id/modules` | Requires `product.update` — creates a module; module keys are unique per product |
| GET | `/products/:id/features` | Requires `product.read` — lists features and their same-product dependencies |
| POST | `/products/:id/features` | Requires `product.update` — creates a feature with an optional module and dependencies |
| GET | `/products/:id/roadmap` | Requires `product.read` — lists roadmap entries ordered by planned end, release and milestone |
| POST | `/products/:id/roadmap` | Requires `product.update` — schedules one active feature for a release/milestone and planned date range |
| GET | `/engineering/specifications?productId=:id` | Requires `product.read` — lists specification versions for one product |
| POST | `/engineering/specifications` | Requires `product.update` — creates specification version 1; supports `Idempotency-Key` |
| POST | `/engineering/specifications/:id/versions` | Requires `product.update` — creates a new append-only version from a prior specification; supports `Idempotency-Key` |
| GET | `/engineering/repositories?productId=:id` | Requires `product.read` — lists registered repository references |
| POST | `/engineering/repositories` | Requires `product.update` — registers a public GitHub repository reference; credentials are not accepted; supports `Idempotency-Key` |
| GET | `/qa/test-plans?productId=:id` | Requires `product.read` — lists QA plans for one product |
| POST | `/qa/test-plans` | Requires `product.update` — creates a plan linked to a canonical project; supports `Idempotency-Key` |
| GET | `/qa/test-cases?planId=:id` | Requires `product.read` — lists cases for a plan |
| POST | `/qa/test-cases` | Requires `product.update` — creates a case with ordered steps; supports `Idempotency-Key` |
| GET | `/qa/test-runs?planId=:id` | Requires `product.read` — lists runs for a plan |
| POST | `/qa/test-runs` | Requires `product.update` — creates a run linked to a canonical task/project; supports `Idempotency-Key` |
| POST | `/qa/test-runs/:id/results` | Requires `product.update` — records a pass/fail/blocked result and evidence metadata; publishes `qa.completed` to Dev 2; supports `Idempotency-Key` |
| POST | `/qa/defects` | Requires `product.update` — creates a defect linked to canonical product/project/task/test-result records; supports `Idempotency-Key` |
| POST | `/qa/defects/:id/retest` | Requires `product.update` — records a retest and updates defect status; supports `Idempotency-Key` |
| POST | `/qa/quality-approvals` | Requires `product.update` — records a QA recommendation/decision and publishes `qa.completed`; supports `Idempotency-Key` |
| GET | `/releases?productId=:id` | Requires `product.read` — lists releases for one product |
| POST | `/releases` | Requires `product.update` — creates a draft release; supports `Idempotency-Key` |
| POST | `/releases/:id/tasks` | Requires `product.update` — adds a canonical task to a release; supports `Idempotency-Key` |
| POST | `/releases/:id/defects` | Requires `product.update` — adds a product defect to a release; supports `Idempotency-Key` |
| POST | `/releases/:id/evidence` | Requires `product.update` — adds passing QA evidence attached to an included task; supports `Idempotency-Key` |
| POST | `/releases/:id/approvals` | Requires `product.update` — adds an approved QA approval for an included task; supports `Idempotency-Key` |
| POST | `/releases/:id/ready` | Requires `product.update` — checks included-task approval and passing evidence before marking the release ready; supports `Idempotency-Key` |
| POST | `/releases/:id/deployments` | Requires `product.update` — records a deployment for a ready release; supports `Idempotency-Key` |
| POST | `/releases/deployments/:id/rollback` | Requires `product.update` — records rollback evidence and moves the deployment/release to rolled-back status; supports `Idempotency-Key` |
| GET | `/notifications` | Requires auth — `?page&pageSize&unreadOnly` (max `pageSize` 100), scoped to the caller |
| PATCH | `/notifications/:id/read` | Requires auth — marks the caller's own notification read (404 if it doesn't exist or belongs to someone else) |
| PATCH | `/notifications/preferences` | Requires auth — `{ mutedCategories: NotificationCategory[], emailOptOutCategories?: NotificationCategory[] }`, muting a category suppresses it entirely; `emailOptOutCategories` keeps it in-app but skips the email send for that category |
| POST | `/documents` | Requires `documents:create` — `{ title, description? }`, creates a `DRAFT` document owned by the caller |
| GET | `/documents` | Requires `documents:view` — `?page&pageSize&status` (max `pageSize` 100), visible org-wide |
| GET | `/documents/:id` | Requires `documents:view` |
| PATCH | `/documents/:id` | Requires `documents:create` **and** caller must own the document (403 otherwise) — `{ title?, description? }` |
| POST | `/documents/:id/versions` | Requires `documents:create` **and** ownership — multipart `file` upload (50 MiB hard cap; the configurable MIME allowlist/size limit from `STORAGE_*` env vars is enforced underneath) |
| GET | `/documents/:id/download` | Requires `documents:view` — streams the latest uploaded version; 404 if none has been uploaded |
| POST | `/documents/:id/approvals` | Requires `documents:approve` — `{ decision: "APPROVED"|"REJECTED", comment? }`; only valid while the document is `DRAFT` (409 otherwise); `APPROVED` emits `document.approved` on the event bus, both decisions write an audit record |
| POST | `/tasks/:id/comments` | Requires `task.comment.create` in the task's project — `{ body, parentId? }`; `parentId` must be an existing comment on the same task |
| GET | `/tasks/:id/comments` | Requires `task.comment.read` — `?limit&cursor`, oldest first |
| PATCH | `/tasks/:id/comments/:commentId` | Author only (403 for anyone else, regardless of role — there is no `task.comment.edit.any`) **and** `task.comment.edit.own` — `{ body }` |
| DELETE | `/tasks/:id/comments/:commentId` | `task.comment.delete.own` for the author, `task.comment.delete.any` for anyone else (leads) — soft delete |
| GET | `/admin/roles` | Requires `role.read` — lists roles with their flattened `permissions: string[]` |
| POST | `/admin/roles` | Requires `role.manage` — `{ name, description?, isPrivileged? }`; 409 if the name already exists |
| PUT | `/admin/roles/:id/permissions` | Requires `role.manage` — `{ permissionCodes: string[] }`; **replaces** the role's entire permission set (400 on an unknown code) |
| GET | `/admin/health` | Requires `admin:health` — DB ping, storage `healthCheck()`, and `background_jobs` status counts/most-recent-failure; `status` is `ok` only when DB and storage both succeed |
| GET | `/admin/integrations` | Requires `admin:health` — `integration_connections` rows (provider/status/lastSyncedAt/lastError only; the schema stores no credentials, so there is nothing to redact) |
| GET | `/admin/settings` | Requires `admin:settings` — all `system_settings` rows folded into one `{ key: value }` object |
| PATCH | `/admin/settings` | Requires `admin:settings` — `{ settings: { [key]: value } }`; upserts each key and writes one audit record covering all of them |
| GET | `/audit` | Requires `audit.read` (ADMIN + MANAGER, not just SUPER_ADMIN) — `?page&pageSize&actorId&affectedEntity&affectedRecordId&actionType&from&to` (max `pageSize` 100), queries `audit_events` |
| GET | `/webhooks` | Requires `webhook.read` — `secret` is never included |
| POST | `/webhooks` | Requires `webhook.create` — `{ url, events: DomainEventName[] }`; response includes the generated `secret` **once** |
| PATCH | `/webhooks/:id` | Requires `webhook.update` — `{ url?, events?, active? }` |
| DELETE | `/webhooks/:id` | Requires `webhook.delete` — soft delete + deactivate, 204 |
| GET | `/webhooks/:id/deliveries` | Requires `webhook.delivery.read` — up to 50 rows, newest first, including failed/retried/dead-lettered attempts |
| POST | `/webhooks/github` | **Public** (no bearer token — GitHub can't supply one) — verifies `X-Hub-Signature-256` against `GITHUB_WEBHOOK_SECRET`; 401 on a bad/missing signature, 503 if not configured. Deduplicates `X-GitHub-Delivery`, persists PR/commit refs for registered repositories, maps explicit `task_id`/`taskId` UUIDs to canonical tasks, and emits `github.pull_request.updated` for mapped PR updates |
| GET | `/integrations/github/status` | Requires `product.read` — returns GitHub connection status and last sync time, never credentials |
| GET | `/integrations/github/repositories?productId=:id` | Requires `product.read` — lists repository references for a scoped product |
| GET | `/integrations/github/pull-requests?productId=:id&repositoryId=:id` | Requires `product.read` — lists synced PR references and canonical task links; `repositoryId` is optional |
| GET    | `/integrations/github/branches?productId=:id&repositoryId=:id`      | Requires `product.read` — lists synced branch references and canonical task links; `repositoryId` is optional                                                                                                                                                                                                                                                                                     |
| GET | `/reports/workload` | Requires `report.workload.read` — raw task counts per assignee by status category (`notStarted/active/done/closed/total`). Operational counts only, not a scoring formula; see note below |
| GET | `/reports/project-health` | Requires `report.project_health.read` — raw per-project counts (`totalTasks/activeTasks/doneTasks/overdueTasks`). Same scope note applies |
| GET | `/reports/approval-bottlenecks` | Requires `report.approval_bottlenecks.read` — raw per-project approval counts by outcome (`pendingApprovals/overduePendingApprovals/approvedCount/rejectedCount/changesRequestedCount/cancelledCount/totalApprovals`). Same scope note applies; `qa-pass-rate` stays unbuilt (no QA/defect table exists yet) |
| POST | `/reports/exports` | Requires `report.export` and global scope — creates a CSV/PDF export; supports `Idempotency-Key` |
| GET | `/reports/exports/:id` | Requires `report.export` — returns only the caller's export metadata/status |
| POST | `/reports/exports/:id/retry` | Requires `report.export` and global scope — retries a failed export |
| GET | `/search` | Requires auth only — `?q&page&pageSize`; internally filters out the `documents` source unless the caller has `documents:view` (never leaks restricted records); also queries the `ISearchableSourcePort` stub (Dev 2/3 entities), which returns no results until Phase 4 swaps in the real provider |
| POST | `/communication/announcements` | Requires `announcements:create` — `{ title, body, targetDivision? }` |
| GET | `/communication/announcements` | Requires auth only — `?page&pageSize` |
| POST | `/communication/announcements/:id/acknowledge` | Requires auth only — idempotent; acknowledging twice returns the same `{ acknowledged: true }` instead of erroring |
| POST | `/communication/discussions` | Requires `discussions:create` — `{ title }` |
| GET | `/communication/discussions` | Requires auth only — `?page&pageSize` |
| POST | `/communication/discussions/:id/comments` | Requires `discussions:create` — `{ body }`; 404 if the discussion doesn't exist |
| GET | `/communication/discussions/:id/comments` | Requires auth only — `?page&pageSize` |
| POST | `/communication/meetings` | Requires `meetings:create` — `{ title, agenda?, notes?, decisions?, scheduledAt, participantUserIds?: string[] }` |
| GET | `/communication/meetings` | Requires auth only — `?page&pageSize` |
| GET | `/communication/meetings/:id` | Requires auth only — includes `participants` and `actionItems` |
| POST | `/communication/meetings/:id/action-items` | Requires `meetings:create` — `{ description, assigneeUserId?, dueDate?, linkedTaskId? }`; a `linkedTaskId` is checked against the `ITaskLinkPort` stub (always "exists" today — real validation arrives with Dev 2's task service at Phase 4) |
| PATCH | `/communication/meetings/action-items/:actionItemId` | Requires `meetings:create` — `{ status?, linkedTaskId? }` |

> **Product, engineering, QA, release and reporting contract (initial slice):** `division` is a scope key checked against existing `user_roles.scope_division`; product status/stage and feature priority/status values remain strings pending an approved catalog. Specification review state is also free-text and has no approval transition yet. Repository registration stores only public GitHub metadata; OAuth, webhook processing and secret handling remain separate Dev 1/Dev 3 integration work. QA plans reference canonical Dev 2 projects/tasks; QA result and quality approval events are published to Dev 2, but Dev 3 never mutates task state. Evidence is stored as Dev 1 storage metadata references, not uploaded by this module. Release readiness requires approved QA approval and passing evidence for every included task; deployment and rollback records are operational metadata, not actual infrastructure execution. Report exports are synchronous, persisted jobs for global-scope users, with CSV/PDF generation and retryable failure state. Product-to-project/task links are intentionally deferred until their canonical cross-module contract is agreed. Roadmap actual start/end fields are retained for reporting but are not writable through this initial API. Replace these temporary choices with the approved organization and linking models before considering Developer 3 scope complete.
>
> **Note:** Errors are RFC 7807 `problem+json` (`Content-Type: application/problem+json`), per the Indus PM REST specification — `{ type: "about:blank", title, status, detail, instance }`. `type` is always `"about:blank"` (no per-error documentation page exists), so `title` carries the generic HTTP status phrase (e.g. `"Conflict"`, `"Not Found"`). Two extension members are kept for existing callers: `error` (the machine-readable business code a service throws, e.g. `task_closed`, `version_conflict` — absent only for exceptions that never set one) and `message` (mirrors `detail`). This replaced a bespoke `{success, statusCode, error, message, path, timestamp}` envelope that had been running since early in the build despite the spec requiring problem+json from the start.
>
> **Note:** `task_comments` (FR-3.5) is threaded one level via `parentId` and soft-deleted via `deletedAt` (filtered out of `GET /tasks/:id/comments`, never hard-deleted). There is no `task.comment.edit.any` permission in the matrix, so editing is author-only regardless of role — not even `SUPER_ADMIN` can edit someone else's comment, only delete it (`task.comment.delete.any`). No notification or webhook fires on comment create — FR-10's trigger list doesn't include one.

> **Note:** Every registered, active webhook subscribed to an emitted domain event (`task.assigned`, `task.submitted`, `task.reviewed`, `task.qa_requested`, `qa.completed`, `task.completed`, `task.reopened`, `task.cancelled`, `document.approved`, `github.pull_request.updated`, `approval.requested`, `approval.decided`) gets a signed delivery attempt — `WebhookDispatcherService` subscribes to `EventBusService` directly. A failed delivery is retried by `WebhookRetryService` on a 1m/5m/30m/2h backoff (5 attempts total) before being left as a dead letter (`success: false`, `nextRetryAt: null`), visible via `GET /webhooks/:id/deliveries`. Signature: `X-Indus-Signature: sha256=<hmac-sha256 of the JSON body, keyed with the webhook's secret>`.

> **Note:** Notification categories and routing (MVP PRD FR-10): `task.reopened`/`task.cancelled` now notify (previously `TaskTransitionsService` changed the status with no notification at all — `NotificationCategory.TASK_REOPENED`/`TASK_CANCELLED`, migration `20261217232655_add_task_reopened_cancelled_categories`). Every notification also routes to email via `IEmailSender` (`CONTRACTS_TOKENS.EMAIL_SENDER`) unless the recipient has put that category in `emailOptOutCategories`. `ConsoleEmailSenderService` is still the only implementation — it logs instead of sending, so this is routing/wiring, not a live mail provider. Approval and gate-skip notices are sent today, but by the tasks module calling `INotificationPublisher` directly, not through domain events: the approver gets `APPROVAL_REQUEST` when approval is requested; the requester gets `PROJECT_UPDATE` when it is decided; on cancel, the approver and requester (except the actor) get `PROJECT_UPDATE`; on a gate skip, the assignee, reviewer and creator (except the actor) get `PROJECT_UPDATE`. `approval.requested`/`approval.decided` are now in `DomainEventName` with `EVENT_NOTIFICATION_MAP` entries (Dev 1 added both together, since the map's `Record<DomainEventName, …>` type won't compile with one and not the other), routed to the approver/requester — see the `recipientUserId` note below. Once Dev 2 switches to emitting them (per the leadership plan's event-flow table, §5: Dev 2 produces, Dev 1 consumes), his direct calls for those come out so nobody is notified twice. Criteria-change and SLA-breach triggers are **not** built: acceptance criteria don't exist in the schema, and there is no SLA escalation.
>
> **Note:** `EVENT_NOTIFICATION_MAP`'s mapping functions can set `recipientUserId` to route a notification to someone other than `event.actorId` — necessary because `actorId` is "who performed the action," which is wrong for events about someone *else* (an assignment's assignee, an approval's approver/requester). Before this, every mapped event notified the actor regardless — e.g. `document.approved` told the approver they'd approved it, and cancelling someone's task told the canceller. Current routing: `task.assigned` → `payload.assigneeId`; `approval.requested` → `payload.approverId`; `approval.decided` → `payload.requestedBy` (category `APPROVAL_DECIDED`, migration `20261218180000_add_approval_decided_category`); `document.approved` → `payload.ownerUserId`; `task.cancelled`/`task.reopened` → the first of `payload.assigneeId`, `payload.createdBy` who isn't the actor (so a lead cancelling notifies the assignee, an assignee cancelling their own task notifies its creator), falling back to the actor only if they're both. Everything else still notifies the actor. When a named recipient *is* the actor (self-assign, cancelling a task you both created and own, approving your own document), no notice is sent at all. The approval notices use `payload.taskTitle`, `payload.dueAt` and `payload.decision` for their text ("Rejected: \"Fix login\""), and link to the approval (`referenceEntity: "approval"`, `referenceId: payload.approvalId`) instead of the event's record. Dev 2 hasn't started emitting `task.assigned` or the approval pair yet.

> **Note:** Inbound GitHub webhook ingestion verifies the signature, deduplicates `X-GitHub-Delivery`, persists PR/commit references for registered repositories, and maps explicit `task_id`/`taskId` UUID references to canonical tasks. A mapped pull request update emits `github.pull_request.updated` without changing task state. GitHub actor IDs are carried as `github:<login>` and the event is not a task transition.

> **Note:** `/reports/*` are raw operational counts owned by Dev 1 (no
> scoring, no QA data) — distinct from "reporting aggregation" (cross-module
> dashboards combining QA outcomes with task/project data), which the
> Developer 2 plan assigns to Dev 3. Confirm this split with Dev 2/Dev 3
> before either side builds further on it. `approval-bottlenecks` is now
> built (`pendingApprovals`/`overduePendingApprovals`/`approvedCount`/
> `rejectedCount`/`changesRequestedCount`/`cancelledCount`/`totalApprovals`
> per project) now that Dev 2's `TaskApprovalRequest` table exists in
> `main` — raw counts only, same no-scoring rule. `qa-pass-rate` is now
> available from Dev 3's QA tables via `/reports/qa`.

> **Note:** `department.*` permission codes are defined in the Permissions
> Matrix but intentionally not seeded or enforced by any Dev 1 endpoint. The
> Developer 1 detailed implementation plan's ownership table assigns
> "organisation" (divisions/departments/teams/employees) to Developer 2.
> A `Department` Prisma model/table exists (migration
> `20261217123944_add_departments_and_webhooks`) but has no owning module —
> left for Developer 2 to take over. See `handoffs/SCOPE_RECONCILIATION_PLAN.md` §7.

> **Note:** A plain `EMPLOYEE` account cannot self-enroll MFA — `/auth/mfa/enroll` requires an `mfaChallengeToken`, which login only issues to privileged accounts or accounts that already have MFA enabled. This matches the WP-01 spec ("MFA for privileged accounts"), not a bug.

---

## 4. Seeded / test accounts

| Account | Role | MFA |
|---|---|---|
| `admin@indus-os.local` (password set during seeding — default `IndusAdmin!2026`) | `SUPER_ADMIN` | Required |

There's no pre-seeded `EMPLOYEE` account — create one via the invite + activate flow below (§5) to test non-privileged login.

---

## 5. Getting an activation token (new employee invite flow)

Activation tokens are **never returned in the API response** and only exist in the database as a SHA-256 hash — the raw token is only available via the console email adapter (`ConsoleEmailSenderService`), which is what local dev uses in place of real email/SMTP.

1. Log in as an admin (`POST /auth/login`), then complete `POST /auth/mfa/verify` to get a real `accessToken` (SUPER_ADMIN always requires MFA).
2. Call `POST /users/invitations` with that `accessToken` and the new user's `email`/`fullName`.
3. Watch the terminal running `npm run start:dev` — it prints a line like:
   ```
   [DEV EMAIL] To: newuser@indus-os.local | Subject: Welcome to Indus OS — Activate Your Account | Body: Activate your account using this token (expires in 48h): <RAW_TOKEN>
   ```
4. Copy `<RAW_TOKEN>` into `POST /auth/activate`:
   ```json
   {
     "token": "<RAW_TOKEN>",
     "password": "SomeNewPassword!2026",
     "acceptPolicy": true
   }
   ```
5. The new user can now log in with that email/password.

The same console-log pattern applies to `POST /auth/password-reset/request` — the reset token is only printed to the server's terminal, never returned in the HTTP response.

---

## 6. Navigating and testing with Postman

This repo tracks its Postman collection as files (Postman's Git-friendly collection format), not a single `.json` export — so you work with it directly in the Postman app connected to this repo's workspace, or via the Postman CLI.

### 6.1 Where things live

```
postman/
  collections/
    Indus OS - WP-01 Phase 1 (Auth, Users & Health)/
      Auth/
        Login.request.yaml
        MFA Enroll.request.yaml
        Verify MFA.request.yaml
        Password Reset Request.request.yaml
        Password Reset Confirm.request.yaml
        Activate Account.request.yaml
      Health/
        Health Check.request.yaml
      Users & Sessions/
        Get My Profile (users-me).request.yaml
        Invite User.request.yaml
        Update User Status (Suspend - Activate).request.yaml
      Notifications/
        List My Notifications.request.yaml
        Mark Notification Read.request.yaml
        Update Notification Preferences.request.yaml
      Documents/
        Create Document.request.yaml
        List Documents.request.yaml
        Get Document.request.yaml
        Update Document.request.yaml
        Upload Document Version.request.yaml
        Download Document Version.request.yaml
        Approve Document.request.yaml
      Admin/
        List Roles.request.yaml
        Create Role.request.yaml
        Update Role Permissions.request.yaml
        System Health.request.yaml
        List Integrations.request.yaml
        Get Settings.request.yaml
        Update Settings.request.yaml
      Audit/
        List Audit Events.request.yaml
      Search/
        Search.request.yaml
      Communication/
        Create Announcement.request.yaml
        List Announcements.request.yaml
        Acknowledge Announcement.request.yaml
        Create Discussion.request.yaml
        List Discussions.request.yaml
        Add Comment.request.yaml
        List Comments.request.yaml
        Create Meeting.request.yaml
        List Meetings.request.yaml
        Get Meeting.request.yaml
        Add Action Item.request.yaml
        Update Action Item.request.yaml
      Projects/                      (Dev 2's endpoints)
        Create Project, Create Project With Taken Key, Add Project Member,
        Add Approver As Project Member, List Project Members,
        Create Project List, Get Gate Rules, Replace Gate Rules
      Tasks/
        Create Task, List Tasks, Get Task, Update Task,
        Update Task With Stale Version, Assign Task, List Task Assignments,
        Change Task Reviewer, then the four Task Comment requests
      Reviews/
        Create Review, List Task Reviews, List My Pending Reviews, Get Review,
        Create Review Comment, List Review Comments, Complete Review,
        Create Review To Cancel, Cancel Review
      Approvals/
        Request Approval, Request Approval While One Is Pending,
        List Task Approvals, List Approvals, Get Approval, Cancel Approval,
        Request Approval Again, Decide Approval (as approver)
      Task Lifecycle/
        Skip Gate, Transition Task, Cancel Task Without Reason, Cancel Task,
        Reopen Task, Delete Task, Get Deleted Task
      Sign Out/                      (runs last: ends your session)
        Revoke Session.request.yaml
        Logout.request.yaml
  postman/fixtures/sample.pdf        (uploaded by Upload Document Version)
  globals/
    workspace.globals.yaml
```

> **Note:** `Auth/MFA Enroll` captures `mfaSecret`; `Verify MFA` then computes the current TOTP code from it in a pre-request script (RFC 6238, the same codes `otplib` produces), so no fixed code is needed. If the account is already enrolled, paste its secret into `mfaSecret` instead.

### 6.2 Opening the collection

- **Postman desktop app:** open the Postman workspace this repo is linked to (via `postman init` / the Git integration) — the collection and folders above appear exactly as listed.
- **Postman CLI (no desktop app needed):**
  ```powershell
  postman login
  postman collection run "postman/collections/Indus OS - WP-01 Phase 1 (Auth, Users & Health)"
  ```

### 6.3 Collection variables (set automatically — don't hardcode tokens)

> Values you set by hand (`memberUserId`, `approverUserId`, `approverAccessToken`, `targetStatusId`, `githubWebhookSecret`, and `mfaSecret` for an already-enrolled account) must be **collection** variables — set them in the collection's Variables tab. The scripts read them with `pm.collectionVariables.get`, which doesn't see environment or global variables of the same name.

Defined on the collection itself (`.resources/definition.yaml`):

| Variable | Set by |
|---|---|
| `baseUrl` | Pre-set to `http://localhost:3000/api/v1` |
| `accessToken` | Auto-captured from `Login` / `Verify MFA` response scripts |
| `mfaChallengeToken` | Auto-captured from `Login` response when MFA is required |
| `sessionId` | Auto-captured from `Login` response |
| `myUserId` | Auto-captured from `Get My Profile` (and again from `Create Project`) — you |
| `inviteEmail` / `invitedUserId` | Generated by `Invite User` (a fresh address per run) / captured from its response, and cleared if the invite fails — `Update User Status` acts only on this user and is skipped without one, so it can never suspend you |
| `totpCode` | Computed by `Verify MFA` from `mfaSecret` |
| `notificationId` | Auto-captured from the first item in `List My Notifications`' response |
| `documentId` | Auto-captured from `Create Document`'s response |
| `roleId` | Auto-captured from `List Roles` (the seeded `SUPER_ADMIN` row) or `Create Role`'s response |
| `announcementId` | Auto-captured from `Create Announcement`'s response |
| `discussionId` | Auto-captured from `Create Discussion`'s response |
| `meetingId` | Auto-captured from `Create Meeting`'s response |
| `actionItemId` | Auto-captured from `Add Action Item`'s response |
| `projectKey` | Generated by `Create Project`'s pre-request script (random, so reruns don't hit `project_key_taken`) |
| `projectId` / `myUserId` | Auto-captured from `Create Project` (`myUserId` is its `createdBy` — you) |
| `memberUserId` | **Set manually** — another existing user; becomes the task's assignee |
| `approverUserId` / `approverAccessToken` | **Set manually** — a third user (an approver can't be the requester, assignee or reviewer) and their access token, used only by `Decide Approval (as approver)` |
| `listId` | Auto-captured from `Create Project List` |
| `taskTypeId` | Auto-captured from the first rule in `Get Gate Rules` |
| `taskId` | Auto-captured from `Create Task` |
| `taskVersion` | Auto-captured from every task-changing response; sent as `If-Match` |
| `targetStatusId` | **Set manually** before `Transition Task` — there's no endpoint that lists statuses |
| `reviewId` / `cancelReviewId` / `reviewCommentId` | Auto-captured from the Reviews requests |
| `approvalId` / `approvalDueAt` | Auto-captured / generated (3 days out) by the Approvals requests |
| `commentId` | Auto-captured from `Create Task Comment`'s response |
| `githubWebhookSecret` | Set manually to the same value as the server's `GITHUB_WEBHOOK_SECRET` env var — the request's pre-request script signs the body with it, exactly as GitHub would |

Each request already references `{{baseUrl}}` and `{{accessToken}}` etc. — you don't need to copy tokens between requests by hand; just run them in order.

### 6.4 Recommended run order (happy path)

1. **Health Check** — confirm the server is up.
2. **Login** (as admin) — if `mfaRequired: true`, the response script captures `mfaChallengeToken`.
3. **MFA Enroll** (first time only, captures `mfaSecret`) → **Verify MFA** — computes the TOTP code from `{{mfaSecret}}` and sends it with `{{mfaChallengeToken}}`; captures `accessToken` + `sessionId`.
4. **Get My Profile (users-me)** — sanity check the token works.
5. **Invite User** — creates a pending account with a fresh email each run; watch the dev-server terminal for the activation token (§5), since Postman can't read server logs for you.
6. **Activate Account** — paste the printed token, set a password.
7. Log in again as the new (non-privileged) user to confirm `mfaRequired: false`.
8. **Update User Status** — suspends/activates the user just invited (skipped if the invite failed). **Revoke Session** and **Logout** are in **Sign Out/**, which runs last, since both end the session everything else uses.
9. **Password Reset Request** → check console for the reset token → **Password Reset Confirm**.
10. **List My Notifications** — captures `notificationId` from the first item (the admin's own direct `publish()` calls and any event-driven notifications both land here).
11. **Mark Notification Read** — uses `{{notificationId}}`, and is skipped when the list was empty (a fresh database, or only notices about your own actions, which aren't sent); re-running **List My Notifications** afterward shows it with `isRead: true`.
12. **Update Notification Preferences** — mutes `ANNOUNCEMENT` by default; trigger a domain event or `publish()` call in that category afterward to confirm no new row is created.
13. **Create Document** — captures `documentId` from the response.
14. **List Documents** / **Get Document** — sanity check the new document is visible (`documents:view` is enough; no ownership check on reads).
15. **Update Document** — succeeds for the owner; try it as a different user to see the 403.
16. **Upload Document Version** — uploads `postman/fixtures/sample.pdf`; the path is relative to the repository root, so run the collection from there.
17. **Download Document Version** — streams the bytes just uploaded back; run it before any version exists to see the 404.
18. **Approve Document** — `documents:approve` only; re-running it on the same document after a decision returns 409 (no re-review in this phase).
19. **List Roles** — captures `roleId` from the seeded `SUPER_ADMIN` row; re-run after **Create Role** to see the new role too.
20. **Create Role** — captures `roleId` from the response; re-running it with the same `name` returns 409.
21. **Update Role Permissions** — replaces whatever role `{{roleId}}` currently points at with exactly `["documents:view", "documents:approve"]`; run against the `REVIEWER` role from step 20, not `SUPER_ADMIN`, unless you intend to narrow the admin account's own access.
22. **System Health** — `status: "degraded"` is expected wherever the DB or S3/local storage isn't actually reachable; that's the signal working, not a bug.
23. **List Integrations** — empty array until something writes an `integration_connections` row (none of Dev 1's endpoints create one yet; Dev 2/3 would on real OAuth connect).
24. **Get Settings** / **Update Settings** — `Update Settings` upserts `maintenanceMode`; re-run **Get Settings** afterward to confirm it stuck.
25. **List Audit Events** — by now there are rows from documents, roles, and settings actions above; try the disabled `actionType`/`affectedEntity`/date filters to scope it down.
26. **Search** — `q=policy` matches the seeded "Example Policy Document" title from **Create Document** only if the caller has `documents:view`; the stub `ISearchableSourcePort` source always returns empty until Phase 4.
27. **Create Announcement** — captures `announcementId`.
28. **List Announcements** / **Acknowledge Announcement** — acknowledging is idempotent; run it twice and confirm the second call still returns `{ acknowledged: true }` rather than an error.
29. **Create Discussion** — captures `discussionId`.
30. **List Discussions** / **Add Comment** / **List Comments** — confirm the comment just added shows up.
31. **Create Meeting** — captures `meetingId`.
32. **List Meetings** / **Get Meeting** — confirm `participants`/`actionItems` arrays are present (empty is fine before step 33).
33. **Add Action Item** — captures `actionItemId`; status starts `OPEN`.
34. **Update Action Item** — moves it to `DONE`; try `linkedTaskId` too (the stub `ITaskLinkPort` accepts any UUID today — real validation arrives at Phase 4).
35. Set `{{memberUserId}}`, `{{approverUserId}}` and `{{approverAccessToken}}` first (§6.3). Run **Projects/** top to bottom (project, members, list, gate rules), then the task requests at the top of **Tasks/** (create, list, get, update, assign, change reviewer). The `…With Taken Key` / `…With Stale Version` requests check the 409 `project_key_taken` / `version_conflict` problem+json errors. **Create Task Comment** — captures `commentId`.
36. **List Task Comments** — confirm it shows up, oldest first.
37. **Update Task Comment** — only works as the comment's own author; try it as a different user to see the 403.
38. **Delete Task Comment** — soft delete; re-running **List Task Comments** afterward no longer shows it.
39. Set `{{githubWebhookSecret}}` first (§6.3) to match the server's `GITHUB_WEBHOOK_SECRET`. **Receive GitHub Webhook** — no `{{accessToken}}` needed (it's a public endpoint); afterward, **List Integrations** (step 23) shows a `github` row with `status: "CONNECTED"`.

40. **Reviews/** — you're the reviewer (set by **Change Task Reviewer**), so the whole folder runs as you: open, comment, pass a review, then open and cancel a second one.
41. **Approvals/** — request, check that a second request while one is pending gets 409 `approval_pending`, cancel, request again, then **Decide Approval (as approver)** runs with `{{approverAccessToken}}`.
42. **Task Lifecycle/** — set `{{targetStatusId}}` before **Transition Task**. Then skip a gate, check that cancelling without a reason is a 422, cancel, reopen, and delete (204, after which **Get Deleted Task** is a 404).

> **Note:** Dev 2's endpoints (Projects, Tasks, Reviews, Approvals, Task Lifecycle) were added to the collection by Dev 1, with their assertions taken from the DTOs. `postman collection lint` passes, but they haven't been run against a live server: the shared Neon dev branch isn't a safe place to create throwaway projects. The multi-user steps (assignee, approver) also need two more real users. Treat a failure there as a possible collection mistake as much as a server bug.

### 6.5 TOTP codes for MFA steps

`Verify MFA` generates the code itself from `{{mfaSecret}}` (see the note under §6.1), so a collection run needs no manual step once the secret is set. To log in by hand instead, use any standard TOTP app or `oathtool` with the same secret; codes last about 30 seconds, so generate one right before sending.

---

## 7. Keeping this doc in sync

When you add or change an endpoint, Postman request, or collection variable:
- Update the table in §3 (API surface).
- Update §6.1 if you added/removed/renamed a saved Postman request.
- Update §6.4 if the recommended test flow changes.

---

## 8. Checks and tests

The same steps CI runs (`.github/workflows/ci.yml`):

```bash
npx prisma generate
npx prisma migrate deploy        # needs DATABASE_URL
npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --exit-code
npm run lint
npm run format:check
npm run typecheck
npm run build                    # then dist/main.js must exist
npm test                         # unit tests (*.spec.ts)
npm run test:e2e                 # e2e tests (test/*.e2e-spec.ts), need a database
```

The e2e tests write to the database, so use a throwaway Postgres, never a shared one or the one in `.env`. For example, with Docker (data kept in memory, removed afterwards):

```bash
docker run -d --name indus-e2e-tmp --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=indus_e2e \
  -p 127.0.0.1:55432:5432 postgres:16-alpine
export DATABASE_URL="postgresql://postgres@127.0.0.1:55432/indus_e2e?schema=public"
export JWT_SECRET=<any local test value>
npx prisma migrate deploy
npm run test:e2e
docker rm -f -v indus-e2e-tmp
```

The e2e suites set up their own data (most call `seedTasks` from `prisma/seed-tasks.ts`), so no manual seeding is needed.

---

## 9. Indus PM tasks module: endpoints

All under `/api/v1`. Permissions are checked on the server per project (`ProjectAccessService`); admins see every project, everyone else only projects they are a member of. Swagger (`/api/docs`) has the full request and response shapes.

| Area | Routes |
|---|---|
| Tasks | `POST /tasks`, `GET /tasks` (cursor pages), `GET /tasks/{id}` (`?include=recentActivity`; includes `pendingApproval`), `PATCH /tasks/{id}`, `DELETE /tasks/{id}` (soft delete, 204; refused with 409 `open_subtasks`) |
| Transitions | `POST /tasks/{id}/transitions` |
| Cancel and reopen | `POST /tasks/{id}/cancel`, `POST /tasks/{id}/reopen` (a reason is required) |
| Reviewer | `PATCH /tasks/{id}/reviewer` (a reason is required) |
| Assignments | `POST /tasks/{id}/assignments` (a reason is required), `GET /tasks/{id}/assignments` (history, newest first) |
| Subtasks | `POST /tasks/{id}/subtasks` (own project, list and, by default, type of the parent; one level only), `GET /tasks/{id}/subtasks` |
| History | `GET /tasks/{id}/history` (every activity event of the task, newest first, cursor pages; needs `activity.read.task`) |
| Reviews | `POST /tasks/{id}/reviews`, `GET /tasks/{id}/reviews`, `GET /reviews`, `GET /reviews/{id}`, `POST /reviews/{id}/complete`, `POST /reviews/{id}/cancel`, `POST /reviews/{id}/comments`, `GET /reviews/{id}/comments` |
| Approvals | `POST /tasks/{id}/approvals`, `GET /tasks/{id}/approvals`, `GET /approvals`, `GET /approvals/{id}`, `POST /approvals/{id}/decisions`, `POST /approvals/{id}/cancel` |
| Gate rules | `GET /projects/{id}/gate-rules`, `PUT /projects/{id}/gate-rules` |
| Gate skips | `POST /tasks/{id}/gate-skips` (a reason is required) |
| Projects, members, lists | `POST /projects`, `GET /projects/{id}/members`, `POST /projects/{id}/members`, `POST /projects/{id}/lists` |

**If-Match** (required: 428 when missing, 409 `version_conflict` when stale): send the task `version` you last read on `PATCH /tasks/{id}`, `DELETE /tasks/{id}`, `PATCH /tasks/{id}/reviewer`, `POST /tasks/{id}/transitions`, `/cancel`, `/reopen` and `/assignments`.

**Idempotency-Key** (optional, 1 to 100 characters): on `POST /tasks`, `/transitions`, `/cancel`, `/reopen`, `POST /tasks/{id}/reviews`, `/reviews/{id}/complete`, `/reviews/{id}/comments`, `POST /tasks/{id}/approvals`, `/approvals/{id}/decisions`, `/approvals/{id}/cancel`, `/tasks/{id}/gate-skips` and `/projects/{id}/lists`. The same key with the same request returns the first response and writes nothing again; the same key with other details is 409.

Every state change writes its activity event in the same transaction as the change; audit entries are written just after. Errors use RFC 7807 problem+json (see the note in §3); the business code is in `error` (for example `version_conflict`). Other differences from the API documents (camelCase fields, `/transitions` instead of `/status`, extra routes) are recorded in `docs/developer-2-decisions.md`.

---

## 10. Migrations

- Prisma applies the folders in `prisma/migrations/` in name order, and each name starts with a timestamp. A new migration must sort after the last one.
- Never edit a migration that has been applied; add a new one.
- One migration PR at a time: merge it (with green CI and the schema diff check at 0) before the next migration PR branches off, so two branches never add migrations with clashing order or changes.

---

## 11. Status (Indus PM tasks module)

**Built:** tasks (create, read, list, update, soft delete), status transitions with the review, QA and approval gates before Done, cancel and reopen, reviewer change, assignments with history, task history, subtasks (one level), reviews (create, complete, cancel, comments), approvals (request, decide, cancel, hand-off from a passed review), gate rules per project and task type, gate skips, Idempotency-Key and If-Match as above, and the minimum project endpoints (create project, list and add members, create lists).

**Not built:**

| Item | Why |
|---|---|
| Acceptance criteria and change requests | Developer 2 (confirmed 19 Dec 2026); also open questions on who may unlock criteria and mark them met |
| QA event consumer (`qa.completed`) | the event's fields and storage are open questions for the technical lead; no QA producer exists yet |
| Organisation, HR, full projects module, SLA escalation, any-of approvers | out of the confirmed scope or deferred by the technical lead |

Developer 2 owns task history, subtasks, criteria and change requests. The open questions for the technical lead are listed in `docs/developer-2-decisions.md`.

---

## 12. Developer 2 documents

- [docs/developer-2-decisions.md](docs/developer-2-decisions.md): decisions, temporary defaults, deviations from the documents, and open questions.
- [docs/PROGRESS.md](docs/PROGRESS.md): progress log, PR by PR, with the checks run.
- The five Indus PM specification documents (PRD, database schema, API spec, backlog, permissions matrix) and the API file `indus-pm-tasks-api-v1.yaml` are kept outside this repository.

