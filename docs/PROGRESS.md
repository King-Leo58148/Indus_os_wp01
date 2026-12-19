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

## PR 7.3 merged; snapshot 2 (18 Dec 2026)

- PR #32 (7.3) merged into `feature/tasks-remaining` at `6f8642b`, CI green. Main had already been merged in (`f3cf07a`, no diff against main in the shared files).
- `snapshot/tasks-for-main-2` pushed from `6f8642b`; draft PR #33 to `main` opened (not merged). Checks on it: migrations from empty and at main with schema diff 0; lint, format, typecheck, build clean; unit 521; e2e 580; CI green.

## PR 6.3: gate rules and the QA gate (18 Dec 2026)

- Branch `feature/tasks-6.3-gate-rules`, from `feature/tasks-remaining` at `6f8642b`. Target: `feature/tasks-remaining`. Briefly stopped for disk space (336 MB free); resumed after the user freed space.
- Migration `20261218140000_add_gate_rules` (additive; RESTRICT foreign keys; timestamptz):
  ```sql
  CREATE TABLE "gate_rules" ("id" UUID NOT NULL, "project_id" UUID NOT NULL, "task_type_id" UUID NOT NULL, "requires_qa" BOOLEAN NOT NULL DEFAULT false, "requires_review" BOOLEAN NOT NULL DEFAULT false, "requires_approval" BOOLEAN NOT NULL DEFAULT false, "approver_user_id" UUID, "approver_role" TEXT, "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updated_at" TIMESTAMPTZ(6) NOT NULL, CONSTRAINT "gate_rules_pkey" PRIMARY KEY ("id"));
  CREATE UNIQUE INDEX "gate_rules_project_id_task_type_id_key" ON "gate_rules"("project_id", "task_type_id");
  ALTER TABLE "gate_rules" ADD CONSTRAINT "gate_rules_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  ALTER TABLE "gate_rules" ADD CONSTRAINT "gate_rules_task_type_id_fkey" FOREIGN KEY ("task_type_id") REFERENCES "task_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  ```
  Rollback: `DROP TABLE "gate_rules";` and delete its `_prisma_migrations` row.
- Routes: `GET`/`PUT /projects/{id}/gate-rules`. Gates on the hand-off and on Done; approver from the gate rule. Defaults and rules: decisions file, "PR 6.3"; the lead's confirmed decisions are recorded there too.
- Existing e2e tests updated, not weakened: hand-off and Done tests on Feature tasks now add the passed QA and technical reviews the gates require; the seed test expects four types; one message now names the role (`MANAGER role`).
- Checks (throwaway Postgres `localhost:55432`, databases `indus_g1` empty and `indus_g1m` at main): migrations applied, schema diff 0 on both; lint, format, typecheck, build clean; unit 564; e2e 612 (14 suites; new suite `tasks-gate-rules`). Mutation: removing the QA check fails 3 unit tests.
- Open: the minimum fields of Developer 3's QA event (not in the lead's message).

## PR 7.4: gate skip (18 Dec 2026)

- PR #34 (6.3) merged into `feature/tasks-remaining` at `bb9f24b`, CI green.
- Branch `feature/tasks-7.4-gate-skip`, from `bb9f24b`. Target: `feature/tasks-remaining`. No migration (the skip is an activity event).
- Route `POST /tasks/{id}/gate-skips` (201). Permission `workflow.gate.skip` (admin, manager, project admin) added to `project-permissions.ts`. The gates honour a skip newer than the latest review or approval request of the kind.
- Defaults: decisions file, "PR 7.4".
- Checks (throwaway Postgres `localhost:55432`, databases `indus_k2` empty and `indus_k2m` at main): migrations applied, schema diff 0 on both; lint, format, typecheck, build clean; unit 581; e2e 635 (15 suites; new suite `tasks-gate-skips`, 23 tests). Mutation: ignoring review-gate skips fails the gates unit tests.

## PR 2.3: delete (18 Dec 2026)

- PR #35 (7.4) merged into `feature/tasks-remaining` at `a2b7967`, CI green. 6.4 (change reviewer) was already merged as #19; nothing in the lead's decisions changes it.
- Branch `feature/tasks-2.3-delete`, from `a2b7967`. No migration. `DELETE /tasks/{id}` (204, soft, `task.delete`, `If-Match`, 409 `open_subtasks`).
- Open for the lead: type changes through PATCH change the gates (decisions file, "PR 2.3: delete").
- Checks (throwaway Postgres `localhost:55432`, database `indus_d2`): migrations applied, schema diff 0; lint, format, typecheck, build clean; unit 587; e2e 650 (15 suites; 15 new delete cases in `tasks-update`).

## Assignments with history: skipped (18 Dec 2026)

- Not defined in any document; question recorded for the lead in the decisions file.

## Minimum project endpoints (18 Dec 2026)

- PR #36 (2.3 delete) merged into `feature/tasks-remaining` at `d93c359`, CI green.
- Branch `feature/projects-minimum-endpoints`, from `d93c359`. No migration. `POST /projects`, `GET`/`POST /projects/{id}/members`, `POST /projects/{id}/lists` in `src/projects`; `ProjectAccessService.canInOrganisation`. Defaults: decisions file, "Minimum project endpoints".
- Checks (throwaway Postgres `localhost:55432`, database `indus_p2`): schema diff 0; lint, format, typecheck, build clean; unit 607; e2e 670 (16 suites; new suite `projects`, 20 tests).
- PR #37 merged into `feature/tasks-remaining` at `8c65252`, CI green.

## End of run 2 (18 Dec 2026)

- Merged into `feature/tasks-remaining` this run: #32 (7.3), #34 (6.3 gate rules and QA gate), #35 (7.4 gate skip), #36 (2.3 delete), #37 (minimum project endpoints). 6.4 was already in (#19).
- Skipped: assignments with history (undefined; question for the lead); 4.1 subtasks (Developer 1's notification call-site PR is not in `main`: #27 added categories and routing only, and no task code publishes TASK_ASSIGNED yet).
- Open for the lead: minimum fields of Developer 3's QA event; type changes through PATCH change the gates; `task_reviews` vs `reviews`; the organisation of a new project; the earlier open questions in the decisions file.
- Next: snapshot `snapshot/tasks-for-main-3` and a draft PR to `main` (not merged). It supersedes draft PR #33.

## After run 2 (18 Dec 2026)

- PR #39 (snapshot 3, `feature/tasks-remaining` at `a6b23e6`) merged into `main` at `ba919bc` on the user's instruction; CI green after the merge. Draft PR #33 shows as merged, because its commits are in #39. `main` and `feature/tasks-remaining` now have the same content.
- QA gap check (no change made): the lead's minimum QA event fields were compared with the PR 6.3 QA gate. The gaps (storage, blocking defects, ordering, duplicates, source, actor, manual reviews) are recorded in the decisions file, "QA event: the lead's minimum fields".
- Throwaway container `indus-e2e-tmp` and its volume removed. The `postgres:16` image I had pulled earlier removed to free disk (1.2 GB free afterwards).

## Run 3 (18 Dec 2026)

Order: (1) this docs PR; (2) `Idempotency-Key` on review complete, approval decisions and approval cancel; (3) `pending_approval` on the task response; (4) assignments with history (PDF wins over the API file).

### Docs: QA event fields and progress
- Branch `docs/qa-event-fields-and-progress`, from `main` at `ba919bc`. Target: `feature/tasks-remaining`. Docs only.
- PR #40 merged into `feature/tasks-remaining` at `2c6fe05`, CI green.

### Idempotency-Key on review complete, approval decisions and cancel
- Branch `feature/tasks-idempotency-actions`, from `2c6fe05`. No migration. Shared helper `src/tasks/idempotency.ts`; defaults in the decisions file.
- Checks (throwaway Postgres `127.0.0.1:55432` on tmpfs, database `indus_r3a`): migrations applied, schema diff 0; lint, format, typecheck, build clean; unit 614; e2e 682 (16 suites; 12 new cases). Mutation: disabling the replay on decisions fails 2 e2e tests.
- PR #41 merged into `feature/tasks-remaining` at `dc105e8`, CI green.

### pendingApproval on the task response
- Branch `feature/tasks-pending-approval`, from `dc105e8`. No migration. `GET /tasks/{id}` adds `pendingApproval` (camelCase, Q20 default); defaults in the decisions file.
- Checks (throwaway Postgres `127.0.0.1:55432` on tmpfs, database `indus_r3b`): migrations applied, schema diff 0; lint, format, typecheck, build clean; unit 617; e2e 685 (16 suites; 3 new cases, plus a new assertion in `tasks-create-read`).
- PR #42 merged into `feature/tasks-remaining` at `98f9f92`, CI green.

### Assignments with history
- Branch `feature/tasks-assignments-history`, from `98f9f92`. Migration `20261218160000_add_task_assignments` (additive; SQL and rollback in the PR). `POST` and `GET /tasks/{id}/assignments`; history rows from task create and PATCH too. Defaults in the decisions file.
- Checks (throwaway Postgres `127.0.0.1:55432` on tmpfs; database `indus_r3c` empty, and `indus_r3b` at the previous schema): migration applied on both, schema diff 0 on both; lint, format, typecheck, build clean; unit 631; e2e 710 (17 suites; new suite `tasks-assignments`, 25 tests). Mutation: PATCH not writing history fails a unit test.
- Blocker for Developer 1: assignment notifications, and the event subscriber that notifies the actor.
- PR #43 merged into `feature/tasks-remaining` at `27ad99a`, CI green.

## End of run 3 (18 Dec 2026)

- Merged into `feature/tasks-remaining` this run: #40 (docs: QA event fields, superseded decisions), #41 (Idempotency-Key on review complete, approval decisions and cancel), #42 (`pendingApproval` on `GET /tasks/{id}`), #43 (assignments with history, migration `20261218160000_add_task_assignments`). Nothing pushed to or merged into `main`.
- `main` is behind `feature/tasks-remaining` by these PRs until the next snapshot.
- Throwaway container `indus-e2e-tmp` removed (data on tmpfs, no volume). Free disk 1.2 GB.
- Blockers for Developer 1: assignment notifications; the event subscriber sends a domain event's notice to the actor, so `task.assigned` is not emitted yet.
- Open for the lead: the QA event gaps (decisions file, "QA event: the lead's minimum fields"); type changes through PATCH change the gates; `task_reviews` vs `reviews`; the organisation of a new project; the earlier open questions in the decisions file.
- Not started (out of this run's scope): 4.1 subtasks, 4.3 history, 5.x criteria, the QA consumer.

## Run 4 (18 Dec 2026)

### Test fix: admin list checks independent of other suites
- PR #45 (snapshot 4) is a draft to `main`, not merged. Its first CI run failed once in `tasks-reviews` › `GET /reviews` (admin page 1 of every review in the database did not contain the test's backdated reviews); the re-run passed.
- Branch `test/isolate-admin-list-assertions`, from `0eac36b`. Test-only. Three admin checks in `tasks-reviews` and `tasks-approvals` now filter on a reviewer or approver that only the test uses, instead of reading page 1 of all rows. No timeout changed.
- Checks (throwaway Postgres `127.0.0.1:55432` on tmpfs, database `indus_f1`): schema diff 0; lint, format, typecheck, build clean; unit 631; e2e 710 three times in a row. With 150 newer reviews and approvals from another organisation added, the old tests fail (2) and the new ones pass.
- PR #46 merged into `feature/tasks-remaining` at `7749e7c`, CI green.

### Idempotency-Key on gate skips and list create
- Branch `feature/idempotency-gate-skips-lists`, from `7749e7c`. No migration. Optional `Idempotency-Key` on `POST /tasks/{id}/gate-skips` and `POST /projects/{id}/lists`; approval `updatedAt` recorded in the decisions file. If-Match on the gate-rules PUT is left for the lead.
- Checks (throwaway Postgres `127.0.0.1:55432` on tmpfs, database `indus_g1`): schema diff 0; lint, format, typecheck, build clean; unit 631; e2e 720 (17 suites; 10 new cases). Mutation: disabling the gate-skip replay fails 3 e2e tests.

### Snapshots and README
- #45 (snapshot 4) and #48 (snapshot 5) were merged into `main` by someone else, not by me.
- PR #52 (README update for the tasks module, docs only) merged into `feature/tasks-remaining` at `cf25453`, CI green. Checks: unit 631; e2e 720 on throwaway database `indus_readme`.

### Merge `main` into `feature/tasks-remaining`
- `main` had #49 (approval bottlenecks report), #50 (docs) and #51 (RFC 7807 problem+json errors), all by others. Branch `docs/sync-main-into-tasks-remaining`, from `cf25453`, merges `main` in.
- One conflict, in the README notification note: kept `main`'s text and corrected it to the code (approval and gate-skip notices are sent directly through `INotificationPublisher`; no Developer 2 contracts PR exists). README §9 and the decisions file now record problem+json errors.

### Merge `main` (#55, #56) into `feature/tasks-remaining`
- PR #57, no conflicts, merged at `17d8d0d` after green CI. Checks (database `indus_sync2`): schema diff 0; unit 646; e2e 720.

### PR A: emit task.assigned
- Branch `feature/emit-task-assigned`, from `17d8d0d`. No migration. `task.assigned` is emitted from task create, PATCH (assignee change to a user) and `POST /tasks/{id}/assignments`, with key `task.assigned:<assignmentId>`. Defaults in the decisions file.
- Checks (throwaway Postgres `127.0.0.1:55432` on tmpfs, database `indus_assigned`): schema diff 0; lint, format, typecheck, build clean; unit 656; e2e 726 (6 new cases in `tasks-assignments`). Mutations: a random key fails 3 unit and 2 e2e tests; no emit on PATCH fails 1 unit and 1 e2e test.
- PR B (approval events, removing the direct approval notices) waits for Developer 1's subscriber text and my OK.

### Merge `main` (#59) into `feature/tasks-remaining`
- PR #60, merged at `471e9c5` after green CI. One test change: self-assignment now sends no notice (#59 skips actor = recipient). Checks (database `indus_sync3`): schema diff 0; unit 663; e2e 726.

### PR B: emit approval.requested and approval.decided
- Branch `feature/emit-approval-events`, from `471e9c5`. No migration. Events emitted from approval request (and the hand-off) and from decisions; the direct notices for those two are removed. Defaults in the decisions file.
- Checks (throwaway Postgres `127.0.0.1:55432` on tmpfs, database `indus_approvals`): schema diff 0; lint, format, typecheck, build clean; unit 673 (new `approval-events.spec.ts`, a contract test against Developer 1's notice map); e2e 736 (10 new cases). Mutations: a random key fails 2 unit and 5 e2e tests; no decided emit fails 4 unit and 7 e2e tests.

### Untrack local planning files committed by mistake
- Commit `dc8d45f` (PR #58) ran `git add docs` and so also committed six untracked local files: the three plan PDFs, `docs/developer-2-brief.md`, `docs/developer-2-work-split.md` and `docs/prompts.md`. No credentials in them, but the lead's PDF is an internal document and the repository is public.
- Branch `chore/untrack-local-docs`: `git rm --cached` on the six files (local copies kept) and added to `.git/info/exclude`. History is not rewritten (no force push), so the files stay readable in `dc8d45f` on `feature/tasks-remaining`. The next snapshot to `main` is a single commit, so `dc8d45f` never enters `main`.
- From now on: stage by exact path only, and check `git status` including untracked files before every commit.


## Run 5 (19 Dec 2026): task history (4.3) and subtasks (4.1)
- Ownership: Developer 2 owns history (4.3), criteria and change requests (Developer 1 confirmed in writing). Subtasks no longer wait on Developer 1 (#55, #59 are on `main`).
- PR #64, `feature/tasks-4.3-history`: `GET /tasks/{id}/history` (reads `activity_events`, `entity_type = 'task'`; needs `activity.read.task`; numeric cursor). No migration. 6 unit and 20 e2e tests. Merged into `feature/tasks-remaining` with a merge commit (`528e25a`) after green CI.
- PR #65, `feature/tasks-4.1-subtasks`: `POST` and `GET /tasks/{id}/subtasks`. No migration. Depth one level (N11 default, unanswered). The create locks the parent row (`FOR UPDATE`) so it cannot race DELETE; checked against a real database (8 rounds of create racing delete, never a live subtask under a deleted parent). 21 unit and 61 e2e tests.
- Closed parent: a subtask under a Done or Cancelled parent is refused with 409 `parent_closed`. TEMPORARY default awaiting the lead. My first build allowed it and my report said so; it was corrected in this run.
- `task.subtask.create` needs no new seeding: it has been in `src/projects/project-permissions.ts` and granted by `prisma/seed-access.ts` since 13 Dec 2026 (my files, not shared with Developer 1). A database seeded since then already has it.
- #65 got `feature/tasks-remaining` merged in (normal merge, no force push) so it holds #64's history e2e file. Its diff against `feature/tasks-remaining` shows only subtask changes.
- Checks on #65 (throwaway Postgres on port 55432, container removed afterwards): schema diff 0; lint, format check, type check, build clean; unit 700 (59 suites); e2e 817 (19 suites).
- No snapshot opened. The next snapshot to `main` must again be a single commit on top of `main` (commit `dc8d45f` is still in this branch's history).
