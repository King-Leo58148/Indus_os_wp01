# Indus OS — WP-01 (Core Infrastructure, Identity and Governance)

Backend for Developer 1's work package: platform foundation, identity/auth, sessions, RBAC/scope guards. NestJS + Prisma + PostgreSQL.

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
   - Default permissions (`users:view`, `users:invite`, `users:manage`, `roles:manage`, `documents:*`, `audit:view`, `admin:health`, `admin:settings`)
   - Two roles: `SUPER_ADMIN` (privileged — MFA required) and `EMPLOYEE` (standard, no MFA required by default)
   - One seeded admin user: `admin@indus-os.local` / `IndusAdmin!2026` (override with `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` env vars before seeding if you want different credentials)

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
| GET | `/notifications` | Requires auth — `?page&pageSize&unreadOnly` (max `pageSize` 100), scoped to the caller |
| PATCH | `/notifications/:id/read` | Requires auth — marks the caller's own notification read (404 if it doesn't exist or belongs to someone else) |
| PATCH | `/notifications/preferences` | Requires auth — `{ mutedCategories: NotificationCategory[] }`, muting a category suppresses future notifications in it |
| POST | `/documents` | Requires `documents:create` — `{ title, description? }`, creates a `DRAFT` document owned by the caller |
| GET | `/documents` | Requires `documents:view` — `?page&pageSize&status` (max `pageSize` 100), visible org-wide |
| GET | `/documents/:id` | Requires `documents:view` |
| PATCH | `/documents/:id` | Requires `documents:create` **and** caller must own the document (403 otherwise) — `{ title?, description? }` |
| POST | `/documents/:id/versions` | Requires `documents:create` **and** ownership — multipart `file` upload (50 MiB hard cap; the configurable MIME allowlist/size limit from `STORAGE_*` env vars is enforced underneath) |
| GET | `/documents/:id/download` | Requires `documents:view` — streams the latest uploaded version; 404 if none has been uploaded |
| POST | `/documents/:id/approvals` | Requires `documents:approve` — `{ decision: "APPROVED"|"REJECTED", comment? }`; only valid while the document is `DRAFT` (409 otherwise); `APPROVED` emits `document.approved` on the event bus, both decisions write an audit record |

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
        Verify MFA.request.yaml
        Logout.request.yaml
        Password Reset Request.request.yaml
        Password Reset Confirm.request.yaml
        Activate Account.request.yaml
      Health/
        Health Check.request.yaml
      Users & Sessions/
        Get My Profile (users-me).request.yaml
        Invite User.request.yaml
        Update User Status (Suspend - Activate).request.yaml
        Revoke Session.request.yaml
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
  globals/
    workspace.globals.yaml
```

> **Known gap:** there's no saved request yet for `POST /auth/mfa/enroll`, even though it's implemented and tested. Add one under `Auth/` if you need to exercise first-time TOTP enrollment from Postman (it needs a valid `mfaChallengeToken`, so chain it after `Login`).

### 6.2 Opening the collection

- **Postman desktop app:** open the Postman workspace this repo is linked to (via `postman init` / the Git integration) — the collection and folders above appear exactly as listed.
- **Postman CLI (no desktop app needed):**
  ```powershell
  postman login
  postman collection run "postman/collections/Indus OS - WP-01 Phase 1 (Auth, Users & Health)"
  ```

### 6.3 Collection variables (set automatically — don't hardcode tokens)

Defined on the collection itself (`.resources/definition.yaml`):

| Variable | Set by |
|---|---|
| `baseUrl` | Pre-set to `http://localhost:3000/api/v1` |
| `accessToken` | Auto-captured from `Login` / `Verify MFA` response scripts |
| `mfaChallengeToken` | Auto-captured from `Login` response when MFA is required |
| `sessionId` | Auto-captured from `Login` response |
| `userId` | Set manually when needed (e.g. for `PATCH /users/:id/status`) |
| `notificationId` | Auto-captured from the first item in `List My Notifications`' response |
| `documentId` | Auto-captured from `Create Document`'s response |

Each request already references `{{baseUrl}}` and `{{accessToken}}` etc. — you don't need to copy tokens between requests by hand; just run them in order.

### 6.4 Recommended run order (happy path)

1. **Health Check** — confirm the server is up.
2. **Login** (as admin) — if `mfaRequired: true`, the response script captures `mfaChallengeToken`.
3. **Verify MFA** — uses `{{mfaChallengeToken}}` + a live TOTP code; captures `accessToken` + `sessionId`.
4. **Get My Profile (users-me)** — sanity check the token works.
5. **Invite User** — creates a pending account; watch the dev-server terminal for the activation token (§5), since Postman can't read server logs for you.
6. **Activate Account** — paste the printed token, set a password.
7. Log in again as the new (non-privileged) user to confirm `mfaRequired: false`.
8. **Update User Status** / **Revoke Session** / **Logout** — exercise the remaining admin/session endpoints.
9. **Password Reset Request** → check console for the reset token → **Password Reset Confirm**.
10. **List My Notifications** — captures `notificationId` from the first item (the admin's own direct `publish()` calls and any event-driven notifications both land here).
11. **Mark Notification Read** — uses `{{notificationId}}`; re-running **List My Notifications** afterward shows it with `isRead: true`.
12. **Update Notification Preferences** — mutes `ANNOUNCEMENT` by default; trigger a domain event or `publish()` call in that category afterward to confirm no new row is created.
13. **Create Document** — captures `documentId` from the response.
14. **List Documents** / **Get Document** — sanity check the new document is visible (`documents:view` is enough; no ownership check on reads).
15. **Update Document** — succeeds for the owner; try it as a different user to see the 403.
16. **Upload Document Version** — point the request's `file` field at a real local file matching `STORAGE_ALLOWED_MIME_TYPES`/`STORAGE_MAX_FILE_SIZE_MB` first (the saved request ships with a placeholder `src` path).
17. **Download Document Version** — streams the bytes just uploaded back; run it before any version exists to see the 404.
18. **Approve Document** — `documents:approve` only; re-running it on the same document after a decision returns 409 (no re-review in this phase).

### 6.5 Generating a TOTP code for MFA steps

The admin account's TOTP secret is whatever `prisma/seed.ts` / your enrollment step produced — use any standard TOTP generator (e.g. Google Authenticator, `oathtool`, or an online TOTP calculator) with that secret to get the current 6-digit code for `Verify MFA`. Codes are time-boxed (~30s), so generate one right before submitting the request.

---

## 7. Keeping this doc in sync

When you add or change an endpoint, Postman request, or collection variable:
- Update the table in §3 (API surface).
- Update §6.1 if you added/removed/renamed a saved Postman request.
- Update §6.4 if the recommended test flow changes.
