# Indus OS — Developer 1 Handoff: Phase 0 & Phase 1
**Work Package:** `WP-01: Core Infrastructure, Identity and Governance`  
**Status:** Build & Unit Tests Passing | **Manual Postman E2E Testing: In Progress (Resume Before Phase 2)**  
**Date:** 2026-12-08

---

## 1. Delivered Scope

### Phase 0: Platform Foundation & Contracts
- **NestJS Modular Monolith & Global Pipeline:**
  - Global prefix `/api/v1`, `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`), and Swagger/OpenAPI at `/api/docs` (`src/main.ts`, `src/app.module.ts`).
  - Standardized error envelope via `GlobalExceptionFilter` (`src/common/filters/http-exception.filter.ts`).
  - Public liveness endpoint `GET /api/v1/health` (`src/health/health.controller.ts`).
- **Shared Contracts & Local Stubs (`src/contracts/`):**
  - DI tokens (`CONTRACTS_TOKENS` in `src/contracts/tokens.ts`) and interfaces (`src/contracts/interfaces.ts`): `IAuditWriter`, `INotificationPublisher`, `IEventBus`, `IEmployeeDirectoryPort`, `IEmailSender`.
  - Active local stubs (`src/contracts/contracts.module.ts`):
    - `StubEmployeeDirectoryService` (stand-in for Dev 2's Employee/Organisation module).
    - `ConsoleEmailSenderService` (logs activation/reset tokens to console; swap for Brevo/SMTP later).
    - `NoopAuditWriterService` (Phase 1 placeholder; replaced by DB-backed `AuditService` in Phase 2).

### Phase 1: Identity, Sessions, RBAC & Scope Guards
- **PostgreSQL / Prisma Schema (`prisma/schema.prisma`):**
  - `users`, `sessions`, `roles`, `permissions`, `user_roles`, `role_permissions`, `mfa_methods`.
  - Seed script (`prisma/seed.ts`) creating default permissions, `SUPER_ADMIN` (privileged, MFA-required) & `EMPLOYEE` roles, and initial admin user (`admin@indus-os.local`).
- **Auth Endpoints (`src/auth/`):**
  - `POST /api/v1/auth/login` (email/username, lockout policy, privileged MFA challenge)
  - `POST /api/v1/auth/mfa/enroll` (first-time TOTP secret & `otpauthUrl` generation)
  - `POST /api/v1/auth/mfa/verify` (TOTP verification via `otplib`)
  - `POST /api/v1/auth/logout` (session revocation)
  - `POST /api/v1/auth/password-reset/request`
  - `POST /api/v1/auth/password-reset/confirm` (expiry & active-session revocation)
  - `POST /api/v1/auth/activate` (invitation token + policy acceptance)
- **Users & Sessions Endpoints (`src/users/`):**
  - `GET /api/v1/users/me` (includes `IEmployeeDirectoryPort` profile)
  - `POST /api/v1/users/invitations` (requires `users:invite`)
  - `PATCH /api/v1/users/:id/status` (requires `users:manage`; revokes sessions on suspend/archive)
  - `DELETE /api/v1/users/:id/sessions/:sessionId` (self or `users:manage`)
- **Guards (`src/rbac/`):**
  - `JwtAuthGuard` (checks active non-revoked session, active user status, privileged MFA), `PermissionsGuard` (`@RequirePermissions`), and `ScopeGuard` (`@RequireScope`).

---

## 2. Setup & Run Commands

1. **Environment:** Copy `.env.example` to `.env` and configure `DATABASE_URL` and `JWT_SECRET` (never commit `.env`).
2. **Database & Seed:**
   ```powershell
   npx.cmd prisma generate
   npx.cmd prisma migrate dev --name init_identity
   npm.cmd run prisma:seed
   ```
3. **Run Dev Server & OpenAPI:**
   ```powershell
   npm.cmd run start:dev
   ```
   - Swagger UI: `http://localhost:3000/api/docs`
   - Health check: `GET http://localhost:3000/api/v1/health`

---

## 3. Verification Evidence
- `npx.cmd prisma generate` — exited `0`
- `npm.cmd run build` — exited `0`
- `npm.cmd test` — **2/2 suites passed (5/5 tests)**:
  - `src/auth/auth.service.spec.ts`: suspended user rejection, privileged MFA challenge, expired reset token rejection.
  - `src/rbac/guards/scope.guard.spec.ts`: cross-scope denial and global-scope bypass.

---

## 4. Cross-Developer Integration Notes
- **Dev 2 (Employees/Organisation):** Implement `IEmployeeDirectoryPort` (`src/contracts/interfaces.ts`) and bind it to `CONTRACTS_TOKENS.EMPLOYEE_DIRECTORY_PORT` in `ContractsModule` during Phase 4.
- **Dev 2 & Dev 3:** You can already decorate your controllers with `@RequirePermissions(...)` and `@RequireScope(...)` from `src/rbac/decorators.ts`; `JwtAuthGuard`, `PermissionsGuard`, and `ScopeGuard` are registered globally.

---

## 5. Known Limitations & Next Phase
- **Manual Postman E2E Testing Remaining (Complete Before Phase 2):**
  - Tested so far: `GET /health`, `POST /auth/login` (admin MFA challenge), `POST /auth/mfa/enroll`, `POST /auth/password-reset/request`.
  - Still to test tomorrow:
    1. `POST /api/v1/auth/mfa/verify` (with latest `secret` within 30s window to obtain `accessToken`)
    2. `GET /api/v1/users/me`
    3. `POST /api/v1/users/invitations` (invite an `EMPLOYEE`)
    4. `POST /api/v1/auth/activate` (using console token) + employee `POST /api/v1/auth/login`
    5. `POST /api/v1/auth/password-reset/confirm`
    6. `PATCH /api/v1/users/:id/status` (suspend/activate)
    7. `DELETE /api/v1/users/:id/sessions/:sessionId` & `POST /api/v1/auth/logout`
- **Audit & Email:** Currently backed by `NoopAuditWriterService` and `ConsoleEmailSenderService` stubs until Phase 2 (`AuditService`) and staging email provider setup.
- **Next Phase (Do Not Start Until Postman Testing Passes):** **Phase 2** — `EventBus`, PostgreSQL `AuditService`, `Notifications` module, S3 `StorageService` (with attachment linking), and basic `Documents` module.
