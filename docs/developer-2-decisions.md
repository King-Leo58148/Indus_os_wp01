# Developer 2 decisions

Read this before asking a question or planning a PR. Last updated: 18 Dec 2026.
When an answer arrives, move it here from "Open" with its source and date.

Older sections are kept as a record. Text marked **SUPERSEDED** has been replaced
by the "Confirmed by the technical lead (18 Dec 2026)" section or by a later PR
section; follow the newer text.

Sources: PRD = document 01, API = document 03, Matrix = document 05.
Q numbers match developer-2-questions.md; N numbers match developer-2-plan.md.

## Confirmed by the technical lead
- CEO and CTO are admins; division and team heads are managers.
- Only project members see a project's tasks; admins see all.
- Reviews and approvals are separate.
- Tasks can be cancelled, and completed tasks reopened.
- There is a waiting-approval status.
- A task includes its history.
- The five Indus PM documents are the current specification.

## Not confirmed
- An earlier reply mentioned custom statuses and automations, "Pending Manager
  Approval", automatic assignment to the manager, a due date and no QA.
  Recorded from a summary: check his exact words before building on it.

## Temporary defaults (unconfirmed)
Approved by me on 13 Dec 2026, not by the technical lead. Replace them if the
lead answers differently.
- Q20, API style: follow the existing code (camelCase, page/pageSize, the current
  error format, 400 for invalid input, password and MFA login). The rules tested
  in Matrix section 9 still return 422. This differs from document 03 and the API
  file.
- Q20, permission codes: document style, for example task.read.
- N1: project grants are held in role records used only for that purpose.
- N2: project viewers are read-only, except admins. An organisation VIEWER is
  also read-only, even when added to a project as a member or admin (my
  default, unconfirmed).
- N3: MFA is required for managers, not for viewers.
- N6: a task must have a type.
- Q9: before work starts, the task creator, or anyone allowed to edit the task,
  sets the reviewer. ("PM" in PRD FR-8.1 is not a role in the Matrix.)
- Q18: a task can include its last 5 events; full history is separate.
- N5: assignee and reviewer must be project members.
- N9: the same create request sent twice returns the first result; the same key
  with different details is rejected with 409.
- N12: the default priority is none.
- A viewer (project or organisation) cannot be an assignee or reviewer; the
  request gets 400. Admins are exempt, as in N2, but must still be members.
- PR 3.1 (status transitions), approved by me on 17 Dec 2026, not by the lead:
  - Route is `POST /tasks/{id}/transitions` (the PDF), not `/status` (documents
    03 and 05). Permission stays `task.status.change`.
  - Transition table (N4), kind `transition`, for the default workflow:
    Not Started > In Progress; In Progress > Not Started (reason);
    In Progress > In Review; In Review > In Progress (reason);
    In Review > QA; QA > In Progress (reason); In Review, QA and
    Awaiting Approval > Done. Nothing else.
  - Awaiting Approval cannot be entered through `/transitions`; a task reaches it
    only when a review passes. Leaving it is done by approval decisions.
  - **SUPERSEDED** (PRs 7.3 and 6.3): Moving into Done is always 409 `approval_required`, for every task type, until
    approvals exist (PR 7.3). `gate_rules` is not created yet: it arrives in the
    PR that first uses it.
  - Cancel and reopen are separate routes with their own rules (`kind` cancel and
    reopen, PR 3.2). Reopen: Done > In Progress; Cancelled > Not Started.
  - Concurrency: `If-Match: <version>` is required. Missing: 428. Stale: 409
    `version_conflict`. The same pair is to be used on PATCH and DELETE (PR 2.3).
    The API file requires If-Match only on PATCH and DELETE, so on this route it
    is a deliberate addition.
  - Errors: 400 malformed input or a status from another workflow; 403 no access;
    404 no task; 409 `transition_not_allowed`, `approval_required`,
    `version_conflict`; 422 a required reason is missing; 428 no If-Match.
  - `Idempotency-Key` is supported (as the API file says), stored in
    `idempotency_keys`. The request hash includes the task, the status, the
    reason and the If-Match version.
  - **SUPERSEDED** for delete (PR 2.3 delete, lead 18 Dec 2026): Open subtasks do not block completion (N11, part 1). Subtask depth and
    deleting a task with open subtasks stay open.
  - Migration `20261217100000_add_transition_rules`: `transition_rules` and the
    `TransitionKind` enum, timestamptz, additive. Column names are
    `from_status_id` and `to_status_id` (document 02 says `from_status`,
    `to_status`). Rollback: drop `transition_rules`, drop the type, delete the
    `_prisma_migrations` row. No task data is touched.
  - Seed: `npx ts-node prisma/seed-tasks.ts` (after `prisma/seed.ts`). It adds
    the rules a default workflow lacks, leaves edited rules alone, skips rules
    whose statuses were renamed, and can run any number of times. A database
    that existed before this migration has no rules, so every transition is 409
    `transition_not_allowed` until the seed is run once after migrating.
- PR 3.2 (cancel and reopen), built on the PR 3.1 decisions, 17 Dec 2026, not
  confirmed by the lead:
  - Routes `POST /tasks/{id}/cancel` and `POST /tasks/{id}/reopen`, body
    `{ reason }`. Permissions `task.cancel` and `task.reopen`. A reason is always
    required; missing or blank is 422.
  - Cancel is allowed from Not Started, In Progress, In Review, QA and Awaiting
    Approval, to Cancelled. A Done or Cancelled task cannot be cancelled (409
    `transition_not_allowed`). Reopen: Done to In Progress, Cancelled to Not
    Started; any other status is 409.
  - Condition C1 (Matrix section 5): a member may cancel or reopen only a task
    they created or are assigned to (403 otherwise). Admins, managers (org role
    MANAGER) and project admins may act on any task in a project they belong to.
    The project permission is checked first.
  - Cancel sets `cancelled_at` and `cancel_reason`. Reopen clears `completed_at`,
    `cancelled_at` and `cancel_reason`, and adds one to `reopen_count`. The
    response now includes `completedAt`, `cancelledAt`, `cancelReason` and
    `reopenCount` (plan gap G11).
  - Same concurrency pair as PR 3.1: If-Match required (428), stale is 409. The
    API file has no If-Match on these routes, so it is a deliberate addition.
    Idempotency-Key is supported, with a separate key space per route.
  - Activity events `task.cancelled` and `task.reopened`; audit actions
    `TASK_CANCELLED` and `TASK_REOPENED`.
  - No schema change. The seed adds the cancel and reopen rules; run
    `npx ts-node prisma/seed-tasks.ts` once after deploying, or those routes
    answer 409 `transition_not_allowed`.
  - Not decided: what happens to subtasks when a parent is cancelled (N11), and
    what happens to an open approval request or review when a task is cancelled
    (PRs 6.x and 7.x).
- PR 2.3 (update), 17 Dec 2026, not confirmed by the lead:
  - `PATCH /tasks/{id}` takes `listId`, `title`, `description`, `taskTypeId`,
    `assigneeId`, `priority`, `startDate`, `dueDate`; at least one. Null clears a
    field, except `title`, `listId` and `taskTypeId` (a task must keep a type,
    N6; document 03's API file allows null there, the recorded default wins).
    A null priority means none (N12).
  - Needs `task.update`. Changing the assignee also needs `task.assign`; changing
    the list also needs `task.move.list`. Any member may edit any task in their
    project (matrix has no condition on `task.update`). Closed (done or
    cancelled) tasks may be edited: no document forbids it.
  - `reviewerId`, `statusId` and their snake_case forms are refused with 422
    (T-20, T-21), even as null, before the version is read, and nothing else in
    the request is saved.
  - Same concurrency pair as the transition routes: If-Match required (428),
    stale 409 `version_conflict`. A request that changes nothing returns the
    task unchanged: no new version, no activity event.
  - Assignee and the dates follow the PR 2.1 rules: project member, not a viewer
    (400), not the reviewer (422), start not after due (400, judged on the dates
    that will be stored).
  - Activity event `task.updated` (only the fields that changed, with versions);
    audit action `TASK_UPDATED`.
  - **SUPERSEDED** (built in PR 2.3 delete): DELETE is NOT built: blocked by N11 (may a task with open subtasks be
    deleted?), which has no recorded default. It stays on PR 2.3's list.
- Later, for reviews and approvals (Phases 6 and 7), same status as above:
  - Completing a review as passed, with a manager and a due date, creates the
    approval request and moves the task to Awaiting Approval in one transaction.
  - A rejected approval cancels the task (N4).
  - **SUPERSEDED** (built in PR 6.3): The QA gate is skipped for now. Known gap: a task can pass review and
    approval with no QA check (Q12, Q19).
- PR 2.2 (list), approved by me on 17 Dec 2026, not by the lead:
  - A `projectId` filter naming a project the caller cannot see returns 200
    with an empty list, not 403. (A single read still gives 403: T-02, T-24.)
  - Update, 17 Dec 2026: the lead says the Developer 2 PDF overrides the five
    documents. PDF section 4 calls for cursor pagination, so PR 2.2 now uses
    `limit` (default 50, maximum 100), `cursor` and `{ data, next_cursor }`,
    ordered by created_at and id. Filters stay camelCase (`projectId`,
    `dueBefore`) because the PDF does not rename them. The remaining Q20 items
    (error format, 422 for validation, permission codes) stay on the recorded
    defaults until the lead answers.
  - Integration branch (my authorisation, 17 Dec 2026): step PRs merge into
    `feature/tasks-remaining` only; nothing goes to `main`.

## Answered by the documents
| Topic | Answer | Source |
|---|---|---|
| Flow | Not Started, In Progress, In Review, then QA and Awaiting Approval where required, then Done | PRD W1 |
| Criteria locking | On entering the first active status; each change is a new version | PRD FR-7.2, 7.4 |
| Approval comments | Required unless approving | PRD FR-5.3 |
| Self-approval | Blocked, even for admins, unless an audited org setting allows it | Matrix O-8 |
| Reviewer after start | Needs permission and a reason; old and new reviewer notified | PRD FR-8.2 |
| Reviewer = assignee | Not allowed by default | PRD FR-8.3 |
| Hidden task (Q21) | The tests expect 403 | Matrix T-02, T-24 |
| Roles | Only admins create roles and grant organization roles. Managers and project admins can also add project members and change their project roles. | Matrix section 3 |

## Our own choices (not confirmed by the lead)
- Resolve permissions and membership in Developer 2's own service.
- SUPER_ADMIN acts as admin, EMPLOYEE as member; seed MANAGER and VIEWER.
- Project roles live in project_members.
- Separate task_comments and activity_events tables.
- Keep Developer 1's users; add a one-row organizations table.
- Seed only the Feature and Release task types.
- "Awaiting Approval" is a temporary status name (Q17).
- Approval decisions return 200.
- No foreign keys to users.
- Developer 2 has its own seed file.
- Statuses carry an initial-status flag.
- Review comments are threaded, through review_comments.parent_id (Q8).
- Someone who is both VIEWER and EMPLOYEE is read-only (PR 1.2).
- A missing or deleted project refuses everyone, admins included (PR 1.2).
- The access service takes the signed-in user (id and role names), not only a
  user ID (PR 1.2).

## Open
- Q2: may criteria be unlocked directly? PRD FR-7.3 and Matrix O-3 allow only a
  change request; Matrix section 3 also grants criteria.unlock to admins,
  managers and project admins.
- Q4: one approver or several? PRD FR-5.2 allows any one of several; document 02
  and the API file store one approver_id.
- Q5: how are reviews and decisions corrected? Matrix O-7 forbids edits and
  deletes and corrects by cancel and re-create; document 02 cascades deletes
  into them, and there is no review cancel endpoint or status.
- **SUPERSEDED** (lead, 18 Dec 2026; built in PRs 6.3, 7.4 and 2.3 delete): Q12,
  Q17, Q19, Q6 and N11 (delete part) below are answered. N7 is answered for the
  minimum project endpoints only.
- Q12: what shows that QA passed? PRD FR-6.4 says a passed QA review; the brief
  and plan expect QA results from Developer 3.
- Q17: is "Pending Manager Approval" the same as "Awaiting Approval"?
- Q19: which task types need review, QA or approval?
- N4: who may move a task, and where do failed, rejected and reopened tasks go?
- Which manager approves, and how long do they have?
- Q3 / N13: who marks criteria met?
- Q6: gate skip is required (PRD FR-4.5, tests T-17 and T-18) but document 03
  has no endpoint for it.
- Q7: where the self-review and self-approval settings live.
- Q10: may someone decide their own change request?
- Q11, Q13, Q16: ownership of extra features, employee data, schedule.
- Q22: which approval counts, and do old passes expire after rework?
- N7: who builds the project, member and list endpoints, and when?
- N8: are ITaskLinkPort and task search Developer 2's?
- N11: may a task with open subtasks be completed or deleted, and how deep can
  subtasks go?
- Should archived projects stay writable? PR 1.2 treats them like active ones.
  Needs an answer before project archiving is built.

## PR 6.4: change reviewer (PATCH /tasks/{id}/reviewer)
- Permission: `task.reviewer.change` always suffices; before work starts (status category NOT_STARTED) `task.update` also suffices (recorded Q9 default). The Matrix (O-2, T-03) says the permission is always needed: DIFFERENCE, flagged in the PR.
- Reason is always required (422). Reviewer == assignee gives 422 (T-06). Not a member / viewer gives 400. Already the reviewer gives 400 (my guess, not in the documents).
- Closed tasks may have the reviewer changed (as PATCH does).
- If-Match: 428 missing, 409 `version_conflict` stale, re-checked in the write.
- Activity `task.reviewer_changed` (same transaction, reason in metadata); audit `TASK_REVIEWER_CHANGED` after commit (failure logged only).
- Notifications: no reviewer-change category exists. TEMPORARY: new reviewer gets REVIEW_REQUEST, old reviewer gets PROJECT_UPDATE; the actor is never notified. Follow-up for Developer 1: add a category.
- No schema change.

## Team split with Developer 1 (approved by me, 17 Dec 2026; not confirmed by the lead)
- Mine: subtasks (4.1), reviews (6.1, 6.2), approvals (7.1, 7.2, 7.3), and resolving the seed conflict with `main`.
- Developer 1: comments (4.2), history (4.3; **SUPERSEDED** 19 Dec 2026: history is mine, see below), acceptance criteria (5.1), change requests (5.2), notification categories and routing, then the assignment and reviewer-change notification call sites.
- Unassigned, blocked (**SUPERSEDED** for 2.3 DELETE, 6.3 and 7.4: built after the lead's answers): 2.3 DELETE (N11), 5.3 (Q3/N13), 6.3 (Q12/Q19), 7.4 (Q6/Q11), 2.4 (N8, contracts.module.ts), 1.3 (Q13, contracts.module.ts), N7.
- Order: 6.1 first. 4.1 does NOT start until Developer 1's notification call-site PR is merged (it edits my task services). **SUPERSEDED** 19 Dec 2026: that work is on `main` (#55, #59), so 4.1 is no longer waiting on Developer 1.
- Migration order: (1) Developer 1 notification categories; (2) Developer 1 `task_comments`; (3) mine `reviews`, `review_comments`; (4) mine `approval_requests`, `approval_decisions`; (5) Developer 1 criteria tables.
- `gate_rules` moved from the 7.1 migration to 7.3 (created in the PR that first uses it).
- Clash rules: Developer 1 builds comments and history as their own module (`src/task-comments/`), reading `tasks` and `activity_events`. The criteria lock is a function Developer 1 supplies and I call from the transition service. Each branch rebases onto `feature/tasks-remaining` and re-runs the schema diff before merging.

## Approval answers (from me, 17 Dec 2026; not confirmed by the lead)
1. Each sub-team has its own approver, who approves only that team's tasks.
2. Two stages: the reviewer approves first, then the manager gives final approval.
3. A rejected task is cancelled (matches the recorded N4 default).
4. The reviewer sets the approval deadline. If nobody responds, it escalates to the reviewer.

### Checked against Q4, Q5, Q7: what fits
- Q4 (one approver or several): the answer is ONE approver per sub-team, which fits the single `approver_id` in document 02 and the API file. PRD FR-5.2 "any-of" is not needed for now.
- Two stages fit the recorded rule: completing a review as passed is the reviewer's stage; the approval request is the manager's final stage. No second approval table is needed.
- Rejected = cancelled fits N4, and reopening (Cancelled to Not Started) keeps old decisions, so Q5/O-7 (append-only) still holds. A new request is made after reopening.
- "Reviewer sets the deadline" fits the recorded rule that the due date is entered when the review is completed, and `due_at` on `approval_requests`.

### Conflicts and gaps (need an answer; none is guessed)
- G-A. "Sub-team" does not exist in the documents or the schema. Document 02 puts the approver in `gate_rules.approver_user_id`, per project and task type. Is a sub-team a project, a department (Developer 1's `Department` model on `main`), or something else? How is a task tied to its team? Until answered, "approves only its own team's tasks" can only be enforced as: the approver must be a member of the task's project.
- G-B. Is the sub-team approver the same person as "the manager" in the final stage? I assume yes (one approver per request). If they are two people, a two-step approval needs a `stage` column and a second decision.
- G-C. Self-approval (Q7, O-8). The reviewer creates the request, so the reviewer can never decide it, even as admin. If the sub-team approver is also the reviewer or the assignee, the task can never be approved without the audited org setting `allow_self_approval`. I will refuse a manager who is the reviewer or assignee when the request is created (400), unless told otherwise.
- G-D. Q5 (corrections): there is still no cancel for a review or a decision, and no status for it. Reject-and-cancel-the-task is the only correction path today.
- G-E. Q22 (stale passes): after changes requested, does the review have to be done again before a new approval request? Recorded default: yes (the old review does not count). Not confirmed.
- G-F. Escalation has no trigger. There is no job scheduler (decided: overdue is computed from `due_at`). So "no response escalates" can only mean: a notification sent when someone reads or lists the request, or a job that Developer 1 would have to provide. Needs a decision.
- G-G. What escalating to the reviewer means. The reviewer cannot decide (they requested it, O-8), so escalation can only be a notification, or a right to reassign the request (G7, `approval.reassign`, which has no endpoint yet) or to cancel it. It cannot hand over the decision.
- G-H. Escalating to the reviewer when the reviewer is the one not responding is circular. The reviewer sets the deadline for the manager but nobody sets a deadline for the review itself, so nothing is overdue and no one is told. Options for the lead: (1) the review has its own due date (set by the assigner, or the task's due date); (2) when the reviewer is the one who is late, escalate to a project lead (project admin or manager), then an admin; (3) allow reassigning the review (G7). I recommend (1) plus (2). Also needs a rule for a reviewer who is removed or deactivated.
- G-I. PRD FR-5.4 says the SLA is configurable and the matrix grants `approval.sla.manage` to admin and manager. The answer makes the deadline per request, set by the reviewer. Is `approval.sla.manage` still needed (a default deadline)?
- G-J. The recorded rule that the QA gate is skipped stays a known gap (Q12, Q19). **SUPERSEDED**: the QA gate is built (PR 6.3).
- **SUPERSEDED** in part (lead, 18 Dec 2026): G-A is answered (a sub-team is an organisational team; `gate_rules` names the approver for now).

## Merge of main into feature/tasks-remaining (17 Dec 2026)
- One conflict, prisma/seed-tasks.ts: kept Developer 1's 15 s transaction timeout and my transition-rule seeding. Pushed after three clean e2e runs (389/389 each, fresh migrated databases).
- Matrix check: all my task-module codes match matrix section 3. 14 of Developer 1's codes differ only in the PROJECT_ADMIN / PROJECT_MEMBER columns (their file leaves those to project-permissions.ts). No effect today.

## PR 6.1 decisions (from me, 17 Dec 2026; temporary, not confirmed by the lead)
- Foreign keys on `reviews` and `review_comments` are RESTRICT (O-7, records are not deleted); document 02 uses CASCADE. DEVIATION. E2E teardown deletes comments and reviews before tasks.
- `ReviewStatus` includes `cancelled` (G8, Q5). DEVIATION from document 02.
- Extra columns: `reviews.created_by`, `reviews.completed_by`, `review_comments.parent_id`. No review due date for now.
- Approver must be a project member with the manager role; an approver who is the reviewer or the assignee is refused when the approval request is created (G-A to G-C).
- After changes are requested, a new review is required (G-E).
- Escalation is notification only and deferred (G-F, G-G). `approval.sla.manage` stays unseeded (G-I). G-H (review has no deadline) stays open.

## PR 6.1: create and read reviews (17 Dec 2026; not confirmed by the lead)
- Routes: `POST /tasks/{id}/reviews` (201, `Idempotency-Key` supported), `GET /tasks/{id}/reviews`, `GET /reviews`, `GET /reviews/{id}`. Cursor pages (`limit`, `cursor`, `next_cursor`), newest first.
- Migration `20261217200000_add_reviews`: `reviews`, `review_comments` (with `parent_id`), enums `ReviewType` and `ReviewStatus`. RESTRICT foreign keys and `cancelled` status are approved deviations from document 02; extra columns `created_by`, `completed_by`; no review due date.
- Enum values in the API are upper case (`TECHNICAL`, `PASSED_WITH_NOTES`), like `priority`; document 03 uses lower case. Code style wins (Q20 default). The database stores lower case.
- Permissions: `review.create` to create; `review.read` to read (project members, viewers included; admin everywhere). Non-members get 403 on an existing review; a missing review or deleted task is 404.
- Reviewer rules: must be a project member and not a viewer (400); not the task's assignee (422). The task's own reviewer and the caller may be the reviewer. Several reviews per task, including of one type, are allowed (corrections will use cancel). Closed tasks may be reviewed. No document says otherwise.
- `GET /reviews` is limited with `task.read` project access (granted to the same roles as `review.read`).
- Activity event `task.review_requested` (on the task, same transaction); audit `REVIEW_CREATED`; the reviewer gets a `REVIEW_REQUEST` notification unless they asked for it themselves.
- Not built here (PR 6.2): complete, comments, cancel.
- E2E hook timeout: the suites' `beforeAll` started the whole app and exceeded Jest's 5 s limit when suites ran in parallel on a busy machine. I added `jest.setTimeout(60_000)` to my e2e suites. This is the likely cause of the one unexplained failed run before (181 failures, 4 suites): not proven, since that output was not saved.

## Deviations from the documents (collected 18 Dec 2026)
All are temporary defaults unless marked approved. None is confirmed by the lead unless it says so.

### Style (Q20 default: the code wins over documents 03 and the API file)
- Field names are camelCase, not snake_case. Enum values in the API are upper case (`HIGH`, `TECHNICAL`), not lower case.
- **SUPERSEDED** (main PR #51, 18 Dec 2026; see the section at the end): Errors use the existing envelope (`success`, `statusCode`, `error`, `message`, ...), not problem+json. Unknown fields give 400 (global validation); the rules that document 05 tests give 422.
- Lists use cursor pagination (`limit`, `cursor`, `next_cursor`), as the PDF requires. The plan's `page`/`pageSize` default was replaced.
- Permission codes are document style (`task.read`), not the `users:manage` style.

### Routes and headers
- `POST /tasks/{id}/transitions` replaces the plan's `/status` (PDF wins).
- `If-Match` is required on transitions, cancel, reopen, PATCH and the reviewer change (missing 428, stale 409 `version_conflict`). The API file only asks for it on PATCH.
- `Idempotency-Key` is supported on task create, transitions, cancel, reopen and review create. Same key and body replays; a different body gives 409. Stored in a new `idempotency_keys` table (N9).

### Tasks
- A task must have a type; `taskTypeId` cannot be cleared (N6; the API file allows null).
- Closed (done or cancelled) tasks may be edited and have their reviewer changed; no document forbids it.
- A PATCH that changes nothing returns the task unchanged, with no new version and no event.
- `PATCH` refuses `reviewerId` and `statusId` (and snake_case forms) with 422 (T-20, T-21).
- **SUPERSEDED** (Done gate built in 7.3 and 6.3): Transition table is a temporary default (N4): Awaiting Approval is unreachable through `/transitions`; Done always gives 409 `approval_required` for now; reopen goes Done to In Progress and Cancelled to Not Started.
- **SUPERSEDED** for delete (built in 2.3, blocked by open subtasks): Open subtasks do not block completion (plan N11 suggested they should). Subtask depth and deleting a parent have no default, so DELETE is not built.
- `gate_rules` is created in PR 7.3, not 3.1 (approved).
- Priority defaults to NONE (N12); project members only as assignee or reviewer (N5).

### Reviewer change (PR 6.4)
- Matrix O-2/T-03 always requires `task.reviewer.change`; the recorded Q9 default also lets `task.update` change it before work starts.
- Naming the person who is already the reviewer gives 400 (my choice).
- Notifications use REVIEW_REQUEST (new reviewer) and PROJECT_UPDATE (old reviewer) because no reviewer-change category exists (Developer 1 follow-up).

### Reviews (PR 6.1, approved by me)
- Foreign keys are RESTRICT, not CASCADE (O-7).
- `ReviewStatus` has `cancelled`, which document 02 lacks.
- Extra columns `reviews.created_by`, `reviews.completed_by`, `review_comments.parent_id`.
- `POST /reviews/{id}/cancel` is not in the API file (G8).

### Access
- Project roles live in `project_members` and in grant-only roles (N1); a project viewer is read-only (N2); MANAGER is privileged and VIEWER is not (N3).
- `criteria.unlock` and the unassigned feature codes (Q11) are not seeded. `approval.sla.manage` is not seeded.
- A one-row `organizations` table stands in for the missing org model; no foreign keys from my tables to `users`; my own `activity_events` table is used with Developer 1's `audit_events`.
- `GET /reviews` is limited with `task.read` access (granted to the same roles as `review.read`).
- Dev 1's 14 identity/notification/report codes lack the PROJECT_ADMIN / PROJECT_MEMBER columns of the matrix; no effect today.

### Known gaps
- **SUPERSEDED** (built in PR 6.3): The QA gate is skipped (Q12, Q19): a task can pass review and approval with no QA check.
- Escalation of approvals is notification only and deferred (G-F, G-G); a review has no deadline (G-H).
- Task link port, employee directory and project/member/list endpoints are not built (N8, Q13, N7). **SUPERSEDED** in part: the minimum project, member and list endpoints are built.

## PR 6.2: complete, cancel and comment on a review (18 Dec 2026; temporary, not confirmed by the lead)
- `POST /reviews/{id}/complete` (200): body `status` (PASSED, FAILED, PASSED_WITH_NOTES) and `summary` (required). Needs `review.complete`, and the caller must be the named reviewer (C4); an admin may complete any review, audited as `REVIEW_COMPLETED_OVERRIDE`. Only pending reviews; otherwise 409 `review_not_pending`. Only the outcome is recorded: the task does not move, and no approval request is created (that comes with 7.1).
- `POST /reviews/{id}/cancel` (200): required reason (blank 422), pending reviews only (409 otherwise). Needs `review.create`; allowed for the person who requested the review. An admin or a project admin (not an org manager who is only a project member) may cancel any pending review, audited as `REVIEW_CANCELLED_OVERRIDE`. NOT in the API file (G8). The reason is stored in `summary`, and who and when in `completed_by` / `completed_at`, because there is no column for them (no migration).
- `POST /reviews/{id}/comments` (201, `Idempotency-Key`), `GET /reviews/{id}/comments` (oldest first, cursor pages; G4, not in the API file). Comments need `review.comment`; reading needs `review.read`. A reply's `parentId` must be a comment on the same review (400). Comments are allowed on decided and cancelled reviews. No edit or delete (G6).
- Activity events on the task: `task.review_completed`, `task.review_cancelled`, `task.review_commented`. Audit for complete and cancel only. Notices (PROJECT_UPDATE): the requester when a review completes, the reviewer when it is cancelled, the other side on a comment; never the actor.
- Failed reviews do not send the task back yet (N4/G9 undecided).

## PR 7.1: approval requests (18 Dec 2026; temporary, not confirmed by the lead)
- Migration `20261218100000_add_approval_requests`: table `approval_requests` (as document 02) and enum `TaskApprovalStatus`; model `TaskApprovalRequest` (avoids the existing `ApprovalDecision` enum and `DocumentApproval` model). RESTRICT foreign key to tasks, no foreign keys to `users`, `timestamptz`. `gate_rules` and `approval_decisions` are NOT here (7.3 and 7.2).
- Routes: `POST /tasks/{id}/approvals` (201, `Idempotency-Key`), `GET /tasks/{id}/approvals`, `GET /approvals`, `GET /approvals/{id}`, `POST /approvals/{id}/cancel`. Cursor pages, newest first. Responses add a computed `overdue` (pending and past `dueAt`); nothing runs at the deadline, and escalation stays deferred.
- Approver rules (G-A to G-C defaults): a project member who holds the org MANAGER role, not a viewer (400); not the requester, the assignee or the task's reviewer (422). The requester can never be the approver (O-8). "Sub-team" is not modelled: the project stands in for it.
- A request needs a future `dueAt`. One pending request per task (409 `approval_pending`, enforced by locking the task row; no partial unique index because Prisma cannot describe one). A finished or cancelled task cannot be sent for approval (409 `task_closed`).
- The hand-off (review 6.2 + approvals): completing a review as PASSED or PASSED_WITH_NOTES with `approverId` and `approvalDueAt` records the outcome, creates the request and moves the task from In Review to Awaiting Approval, in one transaction with a task-version check. Both fields are needed together (400). A failed review cannot be handed off (400). The task must be in review (409 `approval_not_allowed`, nothing written). Needs `approval.request.create`. Completing a review without an approver still records only the outcome.
- Cancel (`approval.cancel`): the requester, or a lead (admin, manager, project admin) per matrix C3. Pending only (409 `approval_not_pending`). A task waiting in Awaiting Approval goes back to In Review in the same transaction (temporary default; otherwise it would be stuck, since nothing else leads out of that status).
- Activity events `task.approval_requested`, `task.approval_cancelled`, and `task.status_changed` (metadata `via`: `review_completed` or `approval_cancelled`); audit `APPROVAL_REQUESTED`, `APPROVAL_CANCELLED`. Notices: the approver (APPROVAL_REQUEST) on request; the approver and requester (PROJECT_UPDATE, never the actor) on cancel.
- Not in the API file: `overdue`, and the hand-off fields on `/reviews/{id}/complete`.
- Reading the two PDF addenda (18 Dec 2026): `task_comments` is Developer 1's; domain events need `schemaVersion` and `orgId` (I write activity rows and do not publish task events yet). OPEN, not changed: the PDF calls my review table `task_reviews`, while my merged migration named it `reviews` (document 02). Renaming needs a migration, so it is recorded here for the lead to decide.

## PR 7.2: approval decisions (18 Dec 2026)

Temporary defaults, to be confirmed:

- `POST /approvals/{id}/decisions` answers **200**, not 201 (G1; matrix T-13 and T-15). Body: `decision` (APPROVED, REJECTED, CHANGES_REQUESTED) and `comment` (up to 5000 characters, trimmed). A rejection or a request for changes needs a comment (422).
- Who may decide (matrix C2, O-8): the named approver with `approval.decide`; an admin as an override, audited as `APPROVAL_DECIDED_OVERRIDE` (T-15); anyone else gets 403 (T-12). The requester can never decide, even as admin or as the named approver (T-14). The `allow_self_approval` org setting (Q7) is not built.
- Only a pending request can be decided (409 `approval_not_pending`; T-22). The status is checked again in the write, so of two simultaneous decisions one wins and the other gets 409.
- Effects on the task, only when it is waiting in the approval status (a request made on demand moves nothing), in the same transaction as the decision and checked against the task version: REJECTED cancels the task (Cancelled status, `cancelledAt`, `cancelReason` = "Approval rejected: <comment>"); CHANGES_REQUESTED sends it back to In Progress (else the first plain active status); APPROVED leaves it in Awaiting Approval, because the gate on Done is PR 7.3. If the workflow has no status to move to, the decision is refused with 409 and nothing is written.
- Decisions are append-only: no update or delete route and a RESTRICT foreign key. KNOWN LIMIT: no database trigger enforces this (it would break test teardown and the CI cleanup). The lead may want one later.
- Table `approval_decisions` (document 02 name). Responses gain `decisions[]` (id, decidedBy, decision, comment, decidedAt), oldest first, on every read (G13).
- Activity events `task.approval_decided` (metadata: approvalId, decision, override, comment) plus `task.cancelled` or `task.status_changed` when the task moves. Audit `APPROVAL_DECIDED` or `APPROVAL_DECIDED_OVERRIDE`. The requester gets a PROJECT_UPDATE notice (not when they are the actor).
- The QA gate before approval stays skipped (known gap). **SUPERSEDED**: built in PR 6.3.

## PR 7.3: the Done gate (18 Dec 2026)

**SUPERSEDED** in part: the lead answered Q19 and PR 6.3 added `gate_rules` and per-type gates; gate skip was built in 7.4.

Built in the smallest form the documents allow. NOT built, because Q19 (which task types need review, QA or approval) has no recorded default: the `gate_rules` table and any per-type gate. No migration in this PR. Q4, Q17 and Q22 are covered by the answers already recorded (one approver per sub-team; the manager approves last).

Temporary defaults:
- Moving a task to a Done status through `/transitions` is allowed only when the task is in the approval status (Awaiting Approval) AND its latest approval request (newest `created_at`, then id) is APPROVED. This applies to every task type, as it did before (N6: a task with no type is gated too). From any other status the answer stays 409 `approval_required`.
- The approval is checked again inside the write, after the version-guarded update has locked the task row. A new request locks the same row, so the latest request cannot change between the check and the write. If the check fails, the whole move is rolled back (no history, no audit).
- Q22: only the latest request counts, so an older approval never satisfies a later pending, rejected, cancelled or changes-requested request. After changes are requested the task leaves Awaiting Approval, so a new review and a new request are needed (G-C); an earlier approval cannot carry over.
- Completing a task now stamps `completed_at` (reopen already cleared it).
- Entering Awaiting Approval still happens only through a passed review (PR 7.1), not through `/transitions` (W2 is met by the hand-off). Gate skip (7.4) is not mine now.
- Not in the API file: the Done gate rule above.

## Confirmed by the technical lead (18 Dec 2026)

These replace the earlier gaps and temporary defaults where they overlap.

- Statuses: Not Started, In Progress, In Review, QA, Awaiting Approval, Done, Cancelled (Q17: "Awaiting Approval" is the name). Task types: Feature, Bug, Task, Release (Q19). QA is required by default for Feature, Bug and Release, not Task, and is configurable per project in `gate_rules`. Valid transitions are enforced.
- Approvers follow a configurable approval-authority matrix. For now `gate_rules` (`approver_user_id` or `approver_role`, per project and task type). A sub-team is an organisational team, not a project (answers G-A); resolving approvers by team waits for the organisation work.
- Escalation: a configurable chain, each escalation recorded. Still deferred (needs a scheduler and reporting lines); notification only.
- Scope: the core flow only, plus assignments with history. No organisation, HR or full projects modules.
- QA gate (6.3): a missing or undefined QA result is never a pass. The gate accepts a passed QA review record, which Developer 3's event will create later. The event schema is not final. The lead's minimum fields are recorded below ("QA event: the lead's minimum fields").
- Gate skip (7.4): needs `workflow.gate.skip`, a mandatory reason, an immutable activity event and notifications. Never through a direct status change.
- Delete: soft delete only; blocked while a task has open subtasks (answers N11 in part; subtask depth stays open).
- Division names must be configurable, never hardcoded.

## QA event: the lead's minimum fields (18 Dec 2026)

From the lead, for Developer 3's QA result event. Nothing is built for it yet (the QA consumer is not started).

- Event id and schema version.
- Task id and project id.
- QA run id.
- Outcome: `passed`, `failed` or `passed_with_notes`.
- Summary and evidence references.
- Open blocking defects.
- Timestamp and source.
- An undefined QA result is never a pass.

Checked against the PR 6.3 QA gate (18 Dec 2026, no change made). The gate reads QA reviews in the `reviews` table; nothing consumes a `qa.completed` event. Gaps, all OPEN for the lead:
- Storage: `reviews` has no column for the event id, schema version, QA run id, evidence references, open blocking defects, source or event timestamp. Options: a `qa_results` table, or new columns on `reviews` (needs a migration either way).
- Blocking defects: the gate ignores them. Does `passed` with open blocking defects count as a pass? (Suggested: no.)
- Order: the gate takes the latest review by `created_at`, not by the event's timestamp, so a late-delivered older event would win.
- Duplicates: a re-delivered event would create a second review. Is the event id the shared envelope's `idempotencyKey` or a new field?
- Source: the shared event envelope in `src/contracts` has no `source` field (Developer 1's shared code).
- Actor: `reviews.reviewer_id` and `created_by` are required user ids; an automated QA run has no user.
- Manual QA reviews (created by a person) also pass the gate today. Should only event-backed results count?

## PR 6.3: gate rules and the QA gate (18 Dec 2026)

- Migration `20261218140000_add_gate_rules`: table `gate_rules` as document 02 (project, task type, `requires_qa`, `requires_review`, `requires_approval`, `approver_user_id`, `approver_role`, unique per project and type), plus `created_at`/`updated_at`. Deviations: RESTRICT foreign keys instead of CASCADE on the project (as in the other task tables); no foreign key from `approver_user_id` to users (as elsewhere in the task tables).
- `GET /projects/{id}/gate-rules` (`gate_rule.read`, everyone in the project) returns the effective rule for every task type of the organisation, with `configured: false` for defaults. `PUT /projects/{id}/gate-rules` (`gate_rule.manage`: admin and manager, not project admins, matrix OQ-1) replaces every rule of the project in one transaction; audited `GATE_RULES_REPLACED`, activity `project.gate_rules_replaced`. Validation: one rule per type, the type must belong to the organisation, not both approver fields, a named approver must be a project member and not a viewer, an approver role must exist (all 400).
- Defaults for a project and type with no rule (temporary where the lead did not decide): QA for Feature, Bug and Release (confirmed); review and approval for every type (temporary; keeps the earlier behaviour). A task with no type, or an unknown type, needs every gate (N6). The QA defaults are matched on the type code (`feature`, `bug`, `release`) in one list in `gates.service.ts`; projects change them with a gate rule.
- What counts as passed: the latest non-cancelled review of the kind (QA, or any other type for the review gate), when it is PASSED or PASSED_WITH_NOTES. Missing, pending, failed or cancelled is never a pass, and a newer failed review outweighs an older pass (Q22 default).
- Where the gates apply, inside the transaction that moves the task: (1) the hand-off into Awaiting Approval (PRD FR-6.4) needs QA and review when required, refused with 409 `qa_required` or `review_required`; (2) Done needs the approval (when required: only from Awaiting Approval with the latest request APPROVED, else 409 `approval_required`), QA and review (when required). With `requires_approval` false, Done is allowed from In Review or QA (the transition table) once the other gates pass.
- The hand-off now also works from the QA status (completing a QA review), so QA-gated tasks can reach Awaiting Approval.
- The approver: a gate rule's `approver_user_id` must be the approver (422 for anyone else; that person needs no particular role); else the approver must hold the rule's `approver_role`, else MANAGER (G-A default). The requester, assignee and reviewer are still refused first (422), even when the rule names them.
- The seed adds the Bug and Task types.
- New permission codes in `project-permissions.ts`: `gate_rule.read` (everyone), `gate_rule.manage` (admin, manager), per matrix section 3.

## PR 7.4: gate skip (18 Dec 2026)

Built to the lead's requirements (`workflow.gate.skip`, mandatory reason, immutable activity event, notifications, never a direct status change). Temporary defaults for what the documents leave open:

- Route `POST /tasks/{id}/gate-skips` with `{gate, reason}`, answering 201: the route proposed for API gap G2 in `docs/developer-2-plan.md` (document 03 has none). Gates: `QA`, `REVIEW`, `APPROVAL`.
- Permission `workflow.gate.skip`: admin, manager and project admin (matrix section 3 and line 718; T-17 member 403, T-18 project admin 201 with audit). Viewers, members and non-members get 403.
- A missing or blank reason is 422 (as for other reasons). The task must be open (409 `task_closed`), and the gate must be required for it by the gate rule or the defaults (409 `gate_not_required`). Skipping approval while a request is pending is refused (409 `approval_pending`): cancel it first.
- Storage: the skip is only an activity event `task.gate_skipped` (metadata: gate, reason, status at the time). No new table and no migration. It is never changed or deleted (no route; activity events are append-only). The task row is locked while the skip is written, so a transition or approval request on the same task sees it.
- Effect: the skip never moves the task. The gates treat it as met when it is newer than the latest review of that kind (QA, or any other review for REVIEW), or newer than the latest approval request (APPROVAL). A newer review or approval request brings the gate back. With approval skipped, Done is allowed from In Review or QA (the transition table) once the other gates pass.
- Audit `GATE_SKIPPED` (with the activity event id). Notices (PROJECT_UPDATE) to the assignee, reviewer and creator, never the actor.

## PR 2.3: delete (18 Dec 2026)

`PATCH /tasks/{id}` was already built (earlier PR 2.3 work). This adds `DELETE /tasks/{id}`, per document 03 and the API file:
- Soft delete only (sets `deleted_at`, bumps `version`); answers 204. Needs `task.delete` (admin, manager, project admin; matrix section 3). Members get 403, even for their own assigned task.
- `If-Match` is required: 428 when missing, 409 `version_conflict` when stale (as for PATCH).
- Refused with 409 `open_subtasks` while the task has a subtask that is not deleted and not in a done or closed status (the lead, 18 Dec 2026). The check runs after the version-checked write has locked the task row, in the same transaction. PR 4.1 must lock the parent row when it creates a subtask, so the two cannot race.
- Activity `task.deleted` and audit `TASK_DELETED`. A deleted task answers 404 everywhere, its reviews and approvals included. Reviews and approval requests are kept (append-only), not cancelled.
- OPEN (for the lead): `PATCH` lets anyone with `task.update` change `taskTypeId`, which changes which gates apply (for example Feature to Task drops the QA gate). Not changed here; options are to restrict type changes to leads or to refuse them once the task has left Not Started.

## Assignments with history (18 Dec 2026): SKIPPED, needs the lead

**SUPERSEDED** (the user, 18 Dec 2026): build it as in the lead's PDF (`POST /tasks/{id}/assignments` and a `task_assignments` table); the PDF wins over the API file. See the later section when it is built.

Not built. No document defines "assignments with history". Today the assignee is changed with `PATCH /tasks/{id}` (`assigneeId`, needs `task.assign`), and every change is written as a `task.updated` activity event with the old and new assignee. Reading that history is task history (4.3, Developer 1's), which is not built yet. Question for the lead: is this (a) a read endpoint for assignment changes (for example `GET /tasks/{id}/assignments` from the activity events), (b) a separate assignment record (who assigned whom, when, and when it ended; needs a table and a migration), or (c) multiple assignees per task?

## Minimum project endpoints (18 Dec 2026)

The lead asked for the minimum to create a project, add and list members, and create a list (document 03 paths; no bodies are defined there or in the API file). Temporary defaults:
- `POST /projects` `{name, key, description?}` → 201. Needs `project.create` from an organisation role (admin, manager; `ProjectAccessService.canInOrganisation`, project roles do not count, organisation viewers never). `key`: 2 to 10 capital letters or digits starting with a letter, unique in the organisation (409 `project_key_taken`). The creator is added as the project's ADMIN member, or a manager could not use the project they made.
- The organisation of a new project: users have no organisation yet, so it follows Developer 1's single-organisation convention (documents and webhooks services): the oldest organisation. To revisit with the organisation work.
- `GET /projects/{id}/members` (`project.member.read`) → `{data: [{userId, role, fullName}]}` ordered by name. No email, to keep personal data out of lists.
- `POST /projects/{id}/members` `{userId, role?}` → 201 (`project.member.add`: admin, manager, project admin). Role defaults to MEMBER. The user must exist, not be deleted and be ACTIVE (400). 409 `already_member`. The new member is notified (PROJECT_UPDATE), unless they added themselves.
- `POST /projects/{id}/lists` `{name, position?}` → 201 (`list.create`: members and up). Without a position the list goes after the last one (0 in an empty project).
- An archived project refuses new members and lists (409 `project_archived`). A deleted project is 404.
- Activity events `project.created`, `project.member_added`, `project.list_created`; audit `PROJECT_CREATED`, `PROJECT_MEMBER_ADDED`, `LIST_CREATED`.
- Not built (not asked): project list, read, update, archive and delete; member removal and role change; list read, update, reorder and delete.

## Idempotency-Key on review complete, approval decisions and approval cancel (18 Dec 2026)

Asked by the user, per the API file. Same behaviour as the other routes that take the header:
- `POST /reviews/{id}/complete`, `POST /approvals/{id}/decisions` and `POST /approvals/{id}/cancel` accept an optional `Idempotency-Key` (1 to 100 characters; otherwise 400). Keys are stored in `idempotency_keys` per user and route, in the same transaction as the change.
- A repeat with the same key and the same request returns the first response, with nothing written again (no second decision, move, activity, audit or notice). The same key with other details is 409. The request fingerprint is: complete: review id, outcome, summary, approver and deadline; decision: approval id, decision and trimmed comment; cancel: approval id.
- Permission is checked before the replay, so a repeat is refused (403) once access is lost or from another user.
- Without a key, a repeat is still 409 `review_not_pending` or `approval_not_pending`. When two copies with one key arrive at once, the loser waits and gets the winner's response.
- A stored response is a snapshot: a replay shows the record as it was when first answered.
- No schema change (the table exists since PR 3.1).

## pendingApproval on the task response (18 Dec 2026)

Asked by the user, per document 03 ("GET TASK (default)" shows `pending_approval`) and the API file's `Task` schema (optional, `Approval` or null). Temporary defaults:
- The field is named `pendingApproval` (camelCase, the recorded Q20 default for every response field), not `pending_approval`.
- `GET /tasks/{id}` always includes it: the task's PENDING approval request (one at most, PR 7.1) in the same shape as `GET /approvals/{id}`, or null. It is not added to the list, create, PATCH, transition or other task responses (the API file marks it optional; document 03 shows it only on GET TASK).
- It needs `approval.read` (granted to the same roles as `task.read` today). A caller without it gets the task without the field, not a 403.

## Assignments with history (18 Dec 2026)

Built as in the lead's PDF (the user, 18 Dec 2026: the PDF wins over the API file): `POST /tasks/{id}/assignments`, a `task_assignments` table, and D2-04 (actor, previous and new assignee, reason, timestamp). PATCH assignment keeps working. Document 02 has no `task_assignments` table and the PDF names it without columns, so the columns and the rules below are temporary defaults:
- Migration `20261218160000_add_task_assignments` (additive): `id`, `task_id` (RESTRICT foreign key, like the other task tables), `previous_assignee_id`, `assignee_id` (null when unassigned through PATCH), `assigned_by`, `reason` (null for create and PATCH), `via` (`create`, `update`, `assignment`), `assigned_at`. No foreign keys to users. Rows are only ever added: no route changes or deletes them. Rollback: `DROP TABLE "task_assignments";` and delete the `_prisma_migrations` row (no other table is touched).
- No backfill: tasks assigned before this migration have no history row for their current assignee (inventing the actor and time would be a false record).
- `POST /tasks/{id}/assignments` `{assigneeId, reason}` answers 201 with the history row and the updated task (`task`). Needs `task.assign` (admin, manager, project admin, member). `If-Match` is required (428 missing, 409 `version_conflict` stale), as on the other task writes. A reason is required (422 when missing or blank). The assignee must be a project member and not a viewer (400), not the reviewer (422) and not the current assignee (400). Unassigning stays on PATCH (`assigneeId: null`). Closed tasks may be reassigned, as with PATCH. No `Idempotency-Key` (If-Match already stops a double write).
- `GET /tasks/{id}/assignments`: the history, newest first, cursor pages (`limit`, `cursor`, `next_cursor`). Needs `task.read`.
- The history row is written in the same transaction as the change, by task create (when an assignee is given), PATCH (when `assigneeId` really changes) and the POST route.
- Activity event `task.assigned` (metadata: reason, assignment id) and audit `TASK_ASSIGNED` for the POST route. PATCH still writes `task.updated`.
- **SUPERSEDED** (PR A, 18 Dec 2026; see "task.assigned domain event" at the end): No notification and no `task.assigned` domain event yet. Two reasons: the team split gives assignment notification call sites to Developer 1, and Developer 1's event subscriber (`notifications-event.subscriber.ts`) sends a domain event's notice to `event.actorId`, so emitting `task.assigned` would notify the person who assigned the task, not the new assignee. For Developer 1.
- E2E teardowns now delete `task_assignments` rows before tasks (12 suites), because of the RESTRICT foreign key. No application code hard-deletes tasks.

## Approval responses: updatedAt (recorded 18 Dec 2026)

- Every approval response (`POST /tasks/{id}/approvals`, `GET /tasks/{id}/approvals`, `GET /approvals`, `GET /approvals/{id}`, decisions, cancel, the review hand-off and `pendingApproval`) includes `updatedAt`, the time of the last status change, from `approval_requests.updated_at`. The API file's `Approval` schema has no `updated_at`. Additive field, built in PR 7.1; recorded here because it was missing from this file (found in the final endpoint check). Temporary default, like `overdue` and `decisions[]`.

## Idempotency-Key on gate skips and list create (18 Dec 2026)

The lead's PDF asks that retryable POSTs take an `Idempotency-Key` or have a natural deduplication key. These two had neither (found in the final endpoint check):
- `POST /tasks/{id}/gate-skips` and `POST /projects/{id}/lists` accept an optional `Idempotency-Key`, as the other routes do (`idempotency_keys`, per user and route, saved in the same transaction as the change). The same key and details return the first response with no second event, audit entry, notice or list; other details give 409; a bad key gives 400. Fingerprints: skip = task, gate and trimmed reason; list = project, name and position.
- The permission check comes before the replay (403 once access is lost). Without a key, nothing changes: a retry makes a second skip or list.
- List create keeps its checks in the same order as before (missing project 404, archived project 409, then permission), so a retry that arrives after the project was archived gets 409 `project_archived`, not the first response.
- Not in the API file: neither route is in it (gate skips are gap G2; lists come from document 03).

## Error format is now RFC 7807 problem+json (recorded 18 Dec 2026)

- `main` PR #51 (shared error filter, not my change) replaced the envelope with problem+json: `{type: "about:blank", title, status, detail, instance, error, message, timestamp}`, `Content-Type: application/problem+json`. `success`, `statusCode` and `path` are gone. The business code stays in `error` (`version_conflict`, `approval_required`, ...), and `message` mirrors `detail`.
- This matches document 03 and the API file, so the Q20 default "current error format" no longer applies to errors. Merged into `feature/tasks-remaining` with `main`; the task e2e suites pass with it (they read `error` and the status code).
- Status codes are unchanged (400, 403, 404, 409, 422, 428).

## task.assigned domain event (PR A, 18 Dec 2026)

Developer 1's #55 changed the subscriber to notify the person named in the payload, not the actor. Developer 1 agreed the payload field names. Decided by me (18 Dec 2026):
- `task.assigned` is emitted by task create (when there is an assignee), `PATCH /tasks/{id}` (when the assignee really changes to a user) and `POST /tasks/{id}/assignments`. Clearing the assignee (`assigneeId: null`) emits nothing.
- Envelope: `recordId` = task id; `actorId` = the person who assigned; `orgId` = the task's organisation; `schemaVersion` `1.0`. Payload: `taskId`, `assigneeId`, `previousAssigneeId`, `assignmentId`, `via` (`create`, `update`, `assignment`).
- `idempotencyKey` = `task.assigned:<assignmentId>` (the history row), so the same assignment always has the same key. The bus and the unique `notifications.idempotency_key` drop a second copy. A request replayed with the same `Idempotency-Key` returns the stored response before any emit.
- Emitted after commit and after the audit entry, best effort, like `task.cancelled` and `task.reopened`: a failure is logged and the change stands. A crash between the commit and the emit loses the event (no outbox; open gap, the lead's PDF asks for one).
- Always emitted, even when the assignee is the actor. Whether the subscriber then notifies the actor is Developer 1's decision (today it does; an e2e test records this).
- There was no direct assignment notice before, so nothing is removed. The notice text and category (`TASK_ASSIGNED`) come from Developer 1's map. `WEBHOOK_EVENT_NAMES` already lists `task.assigned`, so registered webhooks for it now receive deliveries.
- Cancel and reopen keep their random keys (not changed, on purpose).

**SUPERSEDED** (built in PR B, see the next section): Waiting (PR B, not built until I say so): `approval.requested` and `approval.decided`, and removing the direct approval notices. Condition: Developer 1's subscriber text must first include the task title, the due date and the decision outcome, and link to the approval. PR B payloads must carry `decision`, `dueAt`, `approvalId` and `taskTitle`; `recordId` = task id.

## approval.requested and approval.decided events (PR B, 18 Dec 2026)

Built after Developer 1's #59 made the notice text show the task title, the due date and the outcome, and link to the approval. Checked before coding: the subscriber reads `taskTitle` (a string), `dueAt` (an ISO string; left out if missing or invalid), `decision` (`APPROVED`, `REJECTED`, `CHANGES_REQUESTED`, exactly the `TaskApprovalOutcome` values), `approvalId`, `approverId` and `requestedBy`. What I send matches.
- `approval.requested`: emitted by `afterRequest`, so by both `POST /tasks/{id}/approvals` and the review hand-off. Payload: `taskId`, `taskTitle`, `approvalId`, `approverId`, `requestedBy`, `dueAt`. `actorId` = the requester (the reviewer, in a hand-off).
- `approval.decided`: emitted by `POST /approvals/{id}/decisions`. Same payload plus `decision`, `decidedBy` and `override`. `actorId` = whoever decided (an admin, for an override).
- `recordId` = task id; keys `approval.requested:<approvalId>` and `approval.decided:<approvalId>` (an approval is decided once). After commit and after the audit entry, best effort, like the other task events (a crash in between loses the event; no outbox).
- The direct notices for these two actions are removed, so each action gives one notice. The approval-cancel notice and the gate-skip notices are unchanged (direct, no event).
- Changes users will see, from Developer 1's map: the decided notice's category is now `APPROVAL_DECIDED` (was `PROJECT_UPDATE`, so muting `PROJECT_UPDATE` no longer hides it); the notice links to `referenceEntity: 'approval'` (singular), while the cancel notice still uses `'approvals'`; each event notice also writes a `NOTIFICATION_CREATED` audit row.
- Note for Developer 1: if `approverId` or `requestedBy` were missing, the subscriber would fall back to the actor (for example, the requester would be told that the task "needs your approval"). My code always sends both, and a contract test checks it.

## Ownership update and task history (4.3) (19 Dec 2026)
- Owner: Developer 2. Developer 1 confirmed in writing that task history, acceptance criteria, change requests and "mark met" are mine, and the lead's core-flow list names history. This replaces the 17 Dec team split for 4.3.
- Subtasks (4.1) no longer wait on Developer 1: his notification work is on `main` (#55, #59) and `task.assigned` and the approval events are emitted.
- `GET /tasks/{id}/history`: the activity events of the task, newest first, cursor pages (`limit` 1 to 100, default 50; `cursor`, `next_cursor`). Needs `activity.read.task` (everyone with project access, as in the Matrix). 404 for a missing or deleted task, 403 without the permission, 400 for a bad cursor.
- One query covers everything: task, status, assignment, reviewer, review and approval events are all stored with `entity_type = 'task'` and the task id. No schema change.
- The cursor is the numeric `activity_events.id` (the other lists use a UUID), wrapped as opaque base64url. A page reads events strictly older than the cursor for this task only, so a cursor cannot reach another task's events.
- Fields match `recentActivity` (`id`, `eventType`, `actorId`, `before`, `after`, `metadata`, `createdAt`), camelCase like the rest of the repo.
- Not included: project-level and organisation-level activity feeds (`activity.read.project`, `activity.read.org`).

## PR 4.1: subtasks (19 Dec 2026)
- Needs nothing else from Developer 1: `task.assigned` is emitted through the existing `emitTaskAssigned`, and the notification work is on `main` (#55, #59).
- `POST /tasks/{id}/subtasks` (201, the task) and `GET /tasks/{id}/subtasks` (cursor pages, newest first, live subtasks only). Create needs `task.subtask.create` on the parent's project (plus `task.assign` when an assignee is given); list needs `task.read`. 404 for a missing or deleted parent, before any permission check.
- A subtask is an ordinary task row with `parent_task_id` set. It takes the parent's project and list; `projectId` and `listId` in the body are refused (400). Task type defaults to the parent's. Everything else follows `POST /tasks` (assignee, reviewer, dates, priority, status = the initial status of its type's workflow, `task.created` activity, audit `TASK_CREATED`, assignment history and `task.assigned`).
- `Idempotency-Key` is supported and scoped per parent (stored under the endpoint `POST /tasks/{parentId}/subtasks`).
- Depth: ONE LEVEL (422 when the parent is itself a subtask). This is the plan's recorded N11 default; the lead has not answered it. Easy to relax later (remove the two checks).
- Race with DELETE (2.3): the create locks the parent row (`SELECT ... FOR UPDATE`) inside the transaction and re-checks that it is not deleted and not itself a subtask. DELETE takes the same row lock before it counts open subtasks, so a subtask cannot slip in under a parent being deleted.
- The parent's history gets a `task.subtask_created` event (metadata: `subtaskId`, `title`), in the same transaction.
- **TEMPORARY default, awaiting the lead:** a subtask cannot be created under a Done or Cancelled parent (status category `done` or `closed`). 409 with `error: "parent_closed"`. The parent is read under the same row lock as the other checks, so a move to Done cannot slip past. Reopening the parent allows subtasks again. (Replaces my first build, which allowed it; no document settles this.)
- Permission seeding: `task.subtask.create` already exists in `src/projects/project-permissions.ts` (since the Phase 1 permissions PR, 13 Dec 2026) and is granted by `prisma/seed-access.ts`. This PR adds no permission, so nothing new has to be seeded.
- No schema change (`tasks.parent_task_id` exists).

