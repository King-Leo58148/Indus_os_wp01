# Indus OS — Developer 1 Implementation Plan
**Tag:** `Developer 1` | **Work Package:** `WP-01: Core Infrastructure, Identity and Governance`  
**Stack:** NestJS / TypeScript (Modular Monolith) • PostgreSQL • S3-Compatible Storage  
**Primary Coverage:** 18 of 63 pages (`1, 2, 3, 4, 6, 7, 44, 45, 46, 47, 48, 49, 58, 59, 60, 61, 62, 63`)  
**Delivery Baseline:** 14-Day Usable MVP (P1) + Post-MVP Expansion (P2)

---

## 0. Governing documents & current status (2026-12-17)

This plan was written against the original `INDUS_OS_Backend_Developer_1`
PDF. Two more documents now sit above it, in order of authority:

1. **`Indus OS — Official Development Task Order`** — the actual
   management-issued contract for what Indus OS must do (commencement
   5 Dec, final delivery 18 Dec 2026).
2. **`Indus_OS_Developer_1_Detailed_Implementation_Plan.pdf`** (leadership,
   2026-12-17) — an official, additive expansion of *this specific file*.
   It confirms the Dev 1/2/3 split is real, confirms the "Indus PM" five-file
   spec (Permissions Matrix, API spec, DB schema, PRD, backlog) describes
   only the Projects/Tasks/Workflow module *within* Indus OS, not a
   competing product, and settles the ownership boundary with Dev 2/Dev 3
   explicitly (§1 of that document).

Where this file and that document ever disagree on ownership, the
leadership document wins — see `handoffs/SCOPE_RECONCILIATION_PLAN.md` for
the reasoning and one concrete case this already caught (§2 below).

**Actual status vs. the phases below**, as of this commit: Phase 0–1 done;
Phase 2 done except Communication's comment ownership is still flagged
unresolved with Dev 2 (see `handoffs/SCOPE_RECONCILIATION_PLAN.md` §7);
Phase 3 done, plus a Webhooks module (`webhooks`/`webhook_deliveries`,
signed HMAC delivery, no retry queue yet — not in the original table below,
added under "generic integration configuration" per the leadership
document's explicit Dev 1 mandate); Phase 4 not started (blocked on Dev
2/3's modules existing to integrate against); Phase 5 (Communication) is
already built, ahead of this plan's original day-13+ sequencing. Reporting
endpoints from the newer Permissions Matrix are specified but blocked on
Dev 2/3 data. SSO/SCIM (also newer-spec-only) is explicitly deferred
pending a Management/Technical Lead decision per the leadership document's
own decision register.

A `departments` table and Prisma model exist in the schema but have **no
owning Dev 1 code** — the leadership document assigns organisation
structure (divisions/departments/teams) to Dev 2, not Dev 1; see the
ownership table in §3 below, which has never listed `departments` either.

**2026-12-18 update, from reading the full detailed implementation plan
PDF (not just a summary of it):**
- `/reports/approval-bottlenecks` is now built (raw per-project approval
  counts by outcome) — Dev 2's `TaskApprovalRequest` table now exists in
  `main`, which was the only blocker. `/reports/qa-pass-rate` stays
  unbuilt: no QA/defect table exists anywhere in the schema (Dev 3).
- The leadership doc's event-flow table (its §5) settles a real
  ownership question: `task.assigned`/`task.submitted`/`task.reviewed`/
  `approval.requested`/`approval.decided` are all **produced by Dev 2,
  consumed by Dev 1 for notification + audit**. Not the same thing as
  task history/acceptance criteria/change requests, which remain Dev 2's
  per the ownership table (§3) regardless of any informal chat-based
  split that was never written into a governing document.
- **2026-12-18, following Jude's review of his own emit plan:** while
  checking the payload he'd need to send for `approval.requested`/
  `approval.decided`, he caught that `EVENT_NOTIFICATION_MAP`
  (`src/notifications/notifications-event.subscriber.ts`) only ever
  notified `event.actorId` — "who performed the action" — which is
  wrong for an event about someone *else* (an assignment's assignee, an
  approval's approver/requester). It had gone unnoticed because
  `task.assigned`/`task.submitted`/`task.reviewed`/etc. have map entries
  but nothing has ever actually called `eventBus.emit` for them. Fixed:
  mapping functions can now set `recipientUserId`, resolved from the
  event's payload, overriding the `actorId` default. `task.assigned` →
  `payload.assigneeId`. Added `approval.requested`/`approval.decided` to
  `DomainEventName` and `EVENT_NOTIFICATION_MAP` myself (→
  `payload.approverId`/`payload.requestedBy`) rather than waiting on
  Jude's contracts PR for just the two literal names, since the map's
  `Record<DomainEventName, ...>` type means the names and the entries
  have to land together — he can now emit both without touching this
  file, as long as his payload carries those two field names. Flagged,
  not fixed: `task.reopened`/`task.cancelled`/`document.approved` are
  the only genuinely live events today, and all three almost certainly
  have the same bug (e.g. `document.approved`'s `actorId` is the
  approver, so it notifies them that they approved it, not the
  document's owner) — out of scope for what was asked, but the fix is
  the same `recipientUserId` mechanism.
- **Resolved 2026-12-18:** the leadership doc's API conventions (its §4)
  state outright that the Indus PM REST specification uses RFC 7807
  `problem+json` for errors. This codebase used a plain envelope
  (`{success, statusCode, error, message, path, timestamp}`) instead
  since early in the build, despite the spec requiring problem+json from
  the start — not a decision anyone had actually made either way.
  `GlobalExceptionFilter` now emits `application/problem+json`
  (`type`/`title`/`status`/`detail`/`instance`, plus `error`/`message`
  kept as extension members for existing callers — see README). Jerry
  confirmed to proceed directly from the written spec rather than wait
  on a separate Technical Lead sign-off for a requirement the governing
  document already states plainly.

---

## 1. Independence & Decoupling Strategy

To build, migrate, and test your domain completely independently—while allowing **Dev 2** (Employees, Organisation, Projects, Tasks, Approvals) and **Dev 3** (Products, GitHub, QA, Dashboards) to integrate cleanly later—follow these three rules:

1. **Contract-First Interfaces (`libs/contracts` or `src/contracts/`):**
   - **Outbound Services (You provide to Dev 2 & Dev 3):**
     - `IAuditWriter` — transactional/idempotent audit logging
     - `INotificationPublisher` — in-app notification creation
     - `IStorageService` — authorized S3 upload/download & validation
     - `IPermissionChecker` — `@RequirePermissions(...)` and `@RequireScope(...)` guards
     - `IEventBus` — typed internal domain event bus
   - **Inbound Ports (You consume from Dev 2 & Dev 3):**
     - `IEmployeeDirectoryPort` — division, department, reporting manager, job title
     - `IProjectLookupPort` — project existence & scope resolution
     - `ITaskLinkPort` — linking meeting action items to Dev 2 tasks
     - `ISearchableSourcePort` — federated permission-filtered search across Dev 2/3 entities
2. **Local Stub Providers:**
   - Implement seeded/in-memory stub providers (`StubEmployeeDirectoryService`, `StubProjectLookupService`, `StubTaskLinkService`, `StubSearchableSourceService`) behind NestJS DI tokens.
   - Your auth, scope guards, user profiles, documents, and search run 100% standalone. On integration day, Dev 2 and Dev 3 simply swap in their real module providers.
3. **Database Ownership & Data Rules:**
   - Only your owning modules write to your **23 owned tables**; other modules call your agreed services.
   - Cross-domain references (`employeeId`, `projectId`, `productId`, `taskId`) are stored as indexed `UUID` columns without hard cross-module foreign keys during independent development.
   - Enforce unique identifiers, creation/modification timestamps, **controlled archive/soft deletion**, transactional writes, and **retention of assignment, submission, approval, and audit history**.
   - Coordinate all migrations centrally.

---

## 2. Phased Implementation Plan

### Phase 0: Platform Foundation & Shared Contracts (Days 1–2)
**Goal:** Runnable NestJS modular monolith, empty-DB migrations, OpenAPI docs, and frozen cross-developer contracts.

- **Pre-Code Alignment (Required Sign-Offs):**
  - Confirm ORM (TypeORM or Prisma), physical ERD, role-permission matrix, error envelope format, and exact endpoint/event schemas with Tech Lead, Dev 2, and Dev 3.
- **Deliverables:**
  - NestJS module skeleton: `auth`, `users`, `rbac`, `audit`, `notifications`, `storage`, `documents`, `communication`, `admin`, `search`, `events`, `contracts`.
  - PostgreSQL connectivity + centralized ORM migration setup.
  - Global `ValidationPipe` (DTO validation), global exception filter (predictable error envelope), and Swagger/OpenAPI (`/api/docs`).
  - Environment config validation (no secrets committed) + base `/health` endpoint.
  - Typed `IEventBus` & event contracts (`task.assigned`, `task.submitted`, `task.reviewed`, `task.qa_requested`, `qa.completed`, `task.completed`, `task.reopened`, `task.cancelled`, `document.approved`, `github.pull_request.updated`, `approval.requested`, `approval.decided`) including `recordId`, `actorId`, `timestamp`, `correlationId`, `idempotencyKey`, `orgId` and `schemaVersion` — matches the leadership plan's event-envelope minimum (its §5: `event_id`/`event_type`/`occurred_at`/`actor_id`/org-scope/`entity_id`/`correlation_id`/`schema_version`), camelCase per this codebase's JSON convention rather than its snake_case wording. `task.assigned`'s own reviewer-change variant still isn't in the list — not asked for yet. `approval.requested`/`approval.decided` are in the type and in `EVENT_NOTIFICATION_MAP`, but Dev 2 hasn't started emitting either one.
- **Phase Gate:**
  - Fresh checkout boots with documented commands; migrations run on an empty database; `/health` and `/api/docs` are accessible; `contracts/` is merged to the shared integration branch.

---

### Phase 1: Identity, Sessions, RBAC & Scope Guards (Days 3–6)
**Goal:** Complete authentication lifecycle, MFA for privileged accounts, and reusable role/scope guards.

- **Assigned Pages:** `01` (Login), `02` (Password Recovery), `03` (Account Activation), `04` (User Profile Setup), `59` & `60` (Auth/RBAC foundations)
- **Owned Tables:** `users`, `sessions`, `roles`, `permissions`, `user_roles`, `role_permissions`, `mfa_methods`
- **Endpoints:**
  - `POST /api/v1/auth/login` (email/username, lockout on repeated failures, remember-device policy)
  - `POST /api/v1/auth/logout`
  - `POST /api/v1/auth/password-reset/request`
  - `POST /api/v1/auth/password-reset/confirm` (time-limited token validation + password policy)
  - `POST /api/v1/auth/activate` (invitation verification + policy acceptance)
  - `POST /api/v1/auth/mfa/verify` (enforced for privileged accounts)
  - `GET /api/v1/users/me` (profile enriched via `IEmployeeDirectoryPort` stub)
  - `POST /api/v1/users/invitations`
  - `PATCH /api/v1/users/:id/status` (activate/suspend)
  - `DELETE /api/v1/users/:id/sessions/:sessionId` (session revocation)
- **Cross-Cutting Guards & Seeds:**
  - `JwtAuthGuard` / `SessionGuard`, `PermissionsGuard` (`@RequirePermissions`), and `ScopeGuard` (`@RequireScope` using `IEmployeeDirectoryPort` / `IProjectLookupPort` stubs).
  - Deterministic seed script for default roles, permissions, and initial admin account.
- **Phase Gate:**
  - Unit and E2E tests verify: expired reset tokens fail, suspended users cannot authenticate, revoked sessions are rejected, privileged MFA is enforced, and cross-scope access returns `403`.

---

### Phase 2: Events, Audit, Notifications, Storage & Basic Documents (Days 7–10)
**Goal:** Core shared services ready for Dev 2 & Dev 3 + P1 document management.

- **Assigned Pages:** `07` (Notifications Centre), `44` (Document Centre), `45` (Document Details)
- **Owned Tables:** `audit_events`, `notifications`, `documents`, `document_versions`, `document_permissions`, `document_approvals`
- **Deliverables:**
  - **Audit Service (`IAuditWriter`):** Transactional/idempotent writer recording `actorId`, `actionType`, `affectedRecord`, `previousValue`, `newValue`, `timestamp`, `source/sessionDetails`, and `result`.
  - **Notification Service (`INotificationPublisher`):** Event subscribers (e.g., `task.assigned`, `document.approved`) + endpoints:
    - `GET /api/v1/notifications` (scoped & paginated)
    - `PATCH /api/v1/notifications/:id/read`
    - `PATCH /api/v1/notifications/preferences`
  - **Storage Service (`IStorageService`):** S3-compatible upload/download with MIME-type allowlists, file size limits, **attachment linking** (associating files/documents with tasks, projects, announcements, etc.), and authorization checks before issuing/serving files.
  - **Documents Module:**
    - `GET/POST /api/v1/documents`
    - `GET/PATCH /api/v1/documents/:id`
    - `POST /api/v1/documents/:id/versions`
    - `GET /api/v1/documents/:id/download`
    - `POST /api/v1/documents/:id/approvals` (emits `document.approved` + writes audit event)
    - Support document metadata, revision history, and comments (Page 45).
- **Phase Gate:**
  - Simulated `task.assigned` event produces both a notification and an audit record; unauthorized file downloads fail; invalid file types/sizes are rejected.

---

### Phase 3: Administration, Health, Audit Queries & Basic Search (Days 11–12)
**Goal:** Governance endpoints, generic integration config, audit querying, and permission-filtered search.

- **Assigned Pages:** `06` (Global Search - P1), `58` (Admin Dashboard), `59` (User Admin), `60` (Roles & Permissions), `61` (Integration Management - generic), `62` (Audit Logs), `63` (System Settings & Health)
- **Owned Tables:** `system_settings`, `integration_connections`, `webhook_events`, `background_jobs`
- **Endpoints:**
  - `GET/POST /api/v1/admin/roles`
  - `PUT /api/v1/admin/roles/:id/permissions`
  - `GET /api/v1/admin/health` (DB, S3, background job status, backup/recovery status)
  - `GET /api/v1/admin/integrations` (generic integration config, sync status, reconnection controls, and error logs—Dev 3 owns GitHub-specific processing; **never expose credentials in responses or errors**)
  - `GET/PATCH /api/v1/admin/settings`
  - `GET /api/v1/audit` (scoped filtering & pagination)
  - `GET /api/v1/search` (permission-filtered search over `documents` + `ISearchableSourcePort` stub)
  - **Admin Dashboard & User Activity (Pages 58–59):** Expose aggregated dashboard metrics (total users, active sessions, account status, role distribution, recent security events, failed jobs, recent admin actions) and login/access history queries.
- **Phase Gate:**
  - Non-admin users are denied access to `admin/*` and `audit`; `GET /api/v1/search` never leaks restricted records; integration errors sanitize all secrets.

---

### Phase 4: MVP Hardening, Integration & Staging Handover (Days 13–14)
**Goal:** Swap stubs for Dev 2 & Dev 3 implementations and pass the staging end-to-end demonstration.

- **Integration Checklist:**
  1. Replace `StubEmployeeDirectoryService`, `StubProjectLookupService`, `StubTaskLinkService`, and `StubSearchableSourceService` with Dev 2 & Dev 3 module providers.
  2. Verify Dev 2 (`tasks`, `projects`, `approvals`) and Dev 3 (`products`, `github`, `qa`) invoke `IAuditWriter`, `INotificationPublisher`, `IStorageService`, and `IEventBus` using the agreed payloads.
  3. Run unified migrations on staging PostgreSQL.
- **Security & E2E Verification:**
  - Run full negative authorization test suite across integrated modules.
  - Execute staging demo flow: `project registration -> task assignment -> submission -> technical review -> QA -> approval -> live reporting`, confirming audit evidence and notifications at every step.
- **Handover Package:**
  - Module `README.md` with setup commands
  - `.env.example` (no secrets)
  - Exported OpenAPI specification
  - Known limitations & P2 backlog

---

### Phase 5: Post-MVP Expansion / P2 Scope (After Day 14)
**Goal:** Deliver remaining assigned pages without breaking the stable P1 core.

- **Assigned Pages:** `46` (Knowledge Base), `47` (Communication Centre), `48` (Announcements), `49` (Meetings & Action Items), plus expanded `06`, `61`, `63`
- **Owned Tables:** `announcements`, `discussions`, `comments`, `meetings`, `meeting_participants`, `action_items`
- **Deliverables:**
  - **Knowledge Base (Page 46):** Searchable articles, categories, and document references (no full collaborative word processor).
  - **Communication & Announcements (Pages 47–48):**
    - `GET/POST /api/v1/communication/announcements`
    - `POST /api/v1/communication/announcements/:id/acknowledge` (target audience & read confirmation)
    - `GET/POST /api/v1/communication/discussions` + `comments`
  - **Meetings & Action Items (Page 49):**
    - `GET/POST /api/v1/communication/meetings` (agenda, notes, decisions, participants)
    - Link `action_items` to Dev 2's task service via `ITaskLinkPort`.
  - **Expanded Governance & Search:** Email/calendar provider integration, webhook processing (`webhook_events`), background job monitoring (`background_jobs`), advanced document revision history, and recent searches / full cross-module search enrichment.

---

## 3. Developer 1 Ownership Quick Reference

| Domain | Owned Tables (23 Total) | Key Pages |
| :--- | :--- | :--- |
| **Identity** | `users`, `sessions`, `roles`, `permissions`, `user_roles`, `role_permissions`, `mfa_methods` | `01, 02, 03, 04, 59, 60` |
| **Documents** | `documents`, `document_versions`, `document_permissions`, `document_approvals` | `44, 45, 46` |
| **Communication** | `announcements`, `discussions`, `comments`, `meetings`, `meeting_participants`, `action_items`, `notifications` | `07, 47, 48, 49` |
| **Governance** | `audit_events`, `system_settings`, `integration_connections`, `webhook_events`, `background_jobs`, `webhooks`, `webhook_deliveries` | `06, 58, 61, 62, 63` |

---

## 4. Collaboration Rules & Out-of-Scope Guardrails

- **Git & Remote Collaboration:** Use short-lived feature branches, pull requests, peer review, and CI checks. Merge frequently into the shared integration branch. Report completed endpoints, migration changes, test results, blockers, and next tasks daily. Never commit secrets.
- **Out of Scope (Do Not Build in MVP/P2):** AI delivery intelligence, predictive risk, workload optimisation, advanced workflow builder, BI, automated engineering quality, resource/financial planning, and commercial multi-tenancy/billing. Preserve extensibility without implementing full SaaS tenancy.
