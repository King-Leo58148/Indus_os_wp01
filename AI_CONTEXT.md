# Indus OS — Developer 1 (`WP-01`) Specification & Context Reference

> **Purpose:** Single source of truth for any developer or AI assistant working in this repository. Summarizes the `WP-01: Core Infrastructure, Identity and Governance` specification, architectural boundaries, and current implementation state.

---

## 1. Assignment Mandate & Stack
- **Role:** Developer 1 (`WP-01: Core Infrastructure, Identity and Governance`)
- **Architecture:** Single company-owned **NestJS / TypeScript modular monolith** + **shared PostgreSQL** database (using **Prisma ORM**) + S3-compatible object storage.
- **Primary Page Coverage (18 of 63 pages):** `1, 2, 3, 4, 6, 7, 44, 45, 46, 47, 48, 49, 58, 59, 60, 61, 62, 63`.
- **Frontend:** Out of scope for Developer 1. Visual controls remain frontend responsibilities; Developer 1 owns backend APIs, data integrity, and business logic.
- **Delivery Baseline:** 14-day usable MVP (`P1`), followed by `P2` expansion for full assigned scope.

---

## 2. Three-Developer Ownership Split
- **Developer 1 (This Repo / WP-01):** Authentication, sessions, MFA, RBAC & scope guards, audit writer, notifications, S3 storage & attachment linking, documents, communication, admin, generic integration config, audit queries, permission-filtered search, and event bus infrastructure.
- **Developer 2:** Employees, organisation (divisions/departments/managers), projects, tasks, and approval transitions. Owns final task state.
- **Developer 3:** Products, GitHub-specific processing, QA evidence/outcomes, and dashboard/report aggregation.

### Decoupling Pattern (`src/contracts/`)
- **Outbound services provided by Dev 1:** `IAuditWriter`, `INotificationPublisher`, `IStorageService`, `IPermissionChecker` (`@RequirePermissions`, `@RequireScope`), `IEventBus`.
- **Inbound ports consumed by Dev 1 (stubbed until Phase 4 integration):** `IEmployeeDirectoryPort` (`StubEmployeeDirectoryService`), `IProjectLookupPort`, `ITaskLinkPort`, `ISearchableSourcePort`.
- **Email adapter:** `IEmailSender` uses `ConsoleEmailSenderService` in local dev (logs tokens to terminal). Swappable for Brevo/SMTP in staging/prod.

---

## 3. Database Ownership (23 Logical Entities)
Only the owning module writes to its tables; cross-domain links (`employeeId`, `projectId`, `productId`, `taskId`) are stored as UUIDs without hard cross-module FKs during independent development.

- **Identity (7):** `users`, `sessions`, `roles`, `permissions`, `user_roles`, `role_permissions`, `mfa_methods`
- **Documents (4):** `documents`, `document_versions`, `document_permissions`, `document_approvals`
- **Communication (7):** `announcements`, `discussions`, `comments`, `meetings`, `meeting_participants`, `action_items`, `notifications`
- **Governance (5):** `audit_events`, `system_settings`, `integration_connections`, `webhook_events`, `background_jobs`

**Data Rules:** Unique identifiers, FKs, creation/modification timestamps, controlled archive/soft deletion, transactional writes, and retention of assignment, submission, approval, and audit history.

---

## 4. Proposed Domain Events (`IEventBus`)
All events must include `recordId`, `actorId`, `timestamp`, `correlationId`, and `idempotencyKey`:
- `task.assigned`, `task.submitted`, `task.reviewed`, `task.qa_requested`, `qa.completed`, `task.completed`, `document.approved`, `github.pull_request.updated`.

---

## 5. Implementation Status & Policy Defaults

### Completed
- **Phase 0 (Foundation & Contracts):** NestJS + Prisma setup, global `ValidationPipe`, `GlobalExceptionFilter`, Swagger (`/api/docs`), `/api/v1/health`, `src/contracts/`.
- **Phase 1 (Identity, Sessions & RBAC):** `auth/`, `users/`, `rbac/`, `prisma/schema.prisma` (7 Identity tables), `prisma/seed.ts`, unit tests, and [PHASE_1_HANDOFF.md](handoffs/PHASE_1_HANDOFF.md).

### Policy Defaults Chosen (Not Hardcoded in Spec — Subject to Tech Lead Approval)
- **Failed Login Lockout:** Spec requires *"Login error and account-lockout messages"* (Page 5) without specifying a count. Implemented as configurable `.env` values defaulting to **`MAX_FAILED_LOGIN_ATTEMPTS=5`** and **`LOCKOUT_DURATION_MINUTES=15`**.
- **Token TTLs:** `JWT_ACCESS_TTL_SECONDS=900`, `JWT_REFRESH_TTL_SECONDS=604800`, `PASSWORD_RESET_TTL_MINUTES=30`, `INVITATION_TTL_HOURS=48`.

### Pending Phases
- **Phase 2 (Days 7–10):** `EventBus`, DB-backed `AuditService`, `Notifications`, S3 `StorageService` + attachment linking, basic `Documents`.
- **Phase 3 (Days 11–12):** `Admin` (roles, permissions, health, generic integrations with masked credentials, settings), `Audit` queries, basic scoped `Search`.
- **Phase 4 (Days 13–14):** Swap stubs for Dev 2 & Dev 3 providers, negative auth suite, staging E2E demo.
- **Phase 5 (Post-MVP / P2):** Knowledge Base (Page 46), Communication Centre & Announcements (Pages 47–48), Meetings & Action Items linked to Dev 2 tasks (Page 49), expanded search & integrations.

---

## 6. Out of Scope (Do Not Implement in MVP/P2)
AI delivery intelligence, predictive risk, workload optimisation, advanced workflow builder, BI, automated engineering quality, resource/financial planning, and commercial SaaS multi-tenancy/billing.
