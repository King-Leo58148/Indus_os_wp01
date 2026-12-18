# Developer 2 progress log

Integration branch: `feature/tasks-remaining` (never `main`). Throwaway Postgres only.

## Start of the unattended run (18 Dec 2026)
- `feature/tasks-remaining` fast-forwarded to `main` at `769723d` and pushed. Diff against `main`: none.
- Disk freed by removing 13 anonymous Docker volumes left by my throwaway databases, plus scratch files and `~/.cache` (twice). Free space 968 MB (under the 1 GB line; the user said to continue).
- Merged so far: PR 2.2 (#14), 3.1 (#16), 3.2 (#17), 2.3 PATCH (#18), 6.4 (#19), 6.1 (#21).

## Steps

### PR 6.2: complete, cancel, comment on a review
- Branch `feature/tasks-6.2-review-complete`; PR number and commit are added after merge (see below).
- Checks on a throwaway Postgres (`localhost:55432`, `indus_t62`): lint, format, typecheck, build clean; unit 404 passing; e2e 492 passing (11 suites, 51 new). No migration.
- Defaults used (temporary): see decisions file, "PR 6.2". Cancel reason stored in `summary`; override rules for admin and project admin; comments allowed on decided reviews.
- Skipped: nothing. Not built here: approval hand-off (7.1), task moves on a failed review (N4/G9).

### PR 6.2 (merged as #23, `1fceddf`)
- Merged into `feature/tasks-remaining`; CI green. Details in the section above.

### Docs PR (#25, `fda02cb`)
- Added `docs/developer-2-decisions.md`, `-plan.md` and `-questions.md` to the repo; the decisions file is committed with every PR that changes it from now on.

### PR 7.1: approval requests and the review hand-off
- Branch `feature/tasks-7.1-approvals`. `main` was merged into `feature/tasks-remaining` first (Developer 1's PR #24: event envelope, webhook timestamptz migration `20261217224736`); no conflicts and no migration timestamp clash.
- Migration `20261218100000_add_approval_requests`:
  ```sql
  CREATE TYPE "TaskApprovalStatus" AS ENUM ('pending', 'approved', 'rejected', 'changes_requested', 'cancelled');
  CREATE TABLE "approval_requests" (
      "id" UUID NOT NULL, "task_id" UUID NOT NULL, "requested_by" UUID NOT NULL, "approver_id" UUID NOT NULL,
      "status" "TaskApprovalStatus" NOT NULL DEFAULT 'pending', "due_at" TIMESTAMPTZ(6),
      "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updated_at" TIMESTAMPTZ(6) NOT NULL,
      CONSTRAINT "approval_requests_pkey" PRIMARY KEY ("id"));
  CREATE INDEX "approval_requests_task_id_created_at_idx" ON "approval_requests"("task_id", "created_at");
  CREATE INDEX "approval_requests_approver_id_status_idx" ON "approval_requests"("approver_id", "status");
  ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  ```
  Rollback: `DROP TABLE "approval_requests"; DROP TYPE "TaskApprovalStatus";` and delete its `_prisma_migrations` row. Safe only before approval data exists.
- Checks (throwaway Postgres `localhost:55432`, databases `indus_a` empty and `indus_b` at main): migrations applied from empty and on a database at `main`, schema diff 0 both; lint, format, typecheck, build clean; unit 451; e2e 553 (12 suites, 61 new). Mutations (dropping the manager-role check, dropping the C3 check) were caught by the new tests.
- Found on the way: the new e2e suite did not exit because its teardown could not delete tasks that had approval requests (RESTRICT); the teardown now deletes approvals first.
- Defaults used: see the decisions file, "PR 7.1". Skipped: nothing. Open: table name `task_reviews` in the PDF addendum.

## PR 7.2: approval decisions (18 Dec 2026)

- Branch `feature/tasks-7.2-decisions`, from `feature/tasks-remaining` at `8155882`. Target: `feature/tasks-remaining`.
- Migration `20261218120000_add_approval_decisions` (additive; RESTRICT foreign key; timestamptz):
  ```sql
  CREATE TYPE "TaskApprovalOutcome" AS ENUM ('approved', 'rejected', 'changes_requested');
  CREATE TABLE "approval_decisions" ("id" UUID NOT NULL, "approval_id" UUID NOT NULL, "decided_by" UUID NOT NULL, "decision" "TaskApprovalOutcome" NOT NULL, "comment" TEXT, "decided_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "approval_decisions_pkey" PRIMARY KEY ("id"));
  CREATE INDEX "approval_decisions_approval_id_decided_at_idx" ON "approval_decisions"("approval_id", "decided_at");
  ALTER TABLE "approval_decisions" ADD CONSTRAINT "approval_decisions_approval_id_fkey" FOREIGN KEY ("approval_id") REFERENCES "approval_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  ```
  Rollback: `DROP TABLE "approval_decisions"; DROP TYPE "TaskApprovalOutcome";` and delete its `_prisma_migrations` row. Safe only before decisions exist.
- Route: `POST /approvals/{id}/decisions` (200). Reads gain `decisions[]`. Defaults: decisions file, "PR 7.2".
- Checks (throwaway Postgres `localhost:55432`, database `indus_t72b`): migrations from empty, schema diff 0; lint, format, typecheck, build clean; unit 477; e2e 573 (13 suites, 20 new), after merging main (PR #27); at-main database also diff 0. Existing approvals suite teardown now deletes decisions first.
- Skipped: nothing. Untested: a database-level immutability trigger (not built).

## PR 7.3: the Done gate (18 Dec 2026)

- Branch `feature/tasks-7.3-done-gate`, from `feature/tasks-remaining` at `b2e1d1c`. Target: `feature/tasks-remaining`. No migration.
- `POST /tasks/{id}/transitions` into a Done status: allowed only from Awaiting Approval with the latest approval request APPROVED (checked inside the transaction), else 409 `approval_required`; stamps `completed_at`.
- NOT built: `gate_rules` and any per-type gate, because Q19 has no recorded default. Skipped and recorded for the lead.
- Checks (throwaway Postgres `localhost:55432`, database `indus_p73`, after merging main): lint, format, typecheck, build clean; unit 521; e2e 580 (13 suites; 7 new transition cases).
- Defaults: decisions file, "PR 7.3".
