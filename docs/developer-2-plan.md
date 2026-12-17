# Developer 2 plan

Status: draft for review. PR 1.1 is merged (PR #10); nothing else here is built.
Checked against `main` at `141f8fa`, `docs/indus-pm/` and the brief.

How to read this:

- **01–05** are the documents in `docs/indus-pm/`. **API file** is `indus-pm-tasks-api-v1.yaml`.
- **Q2–Q22** are the questions in `docs/developer-2-questions.md`.
- **N1–N13** are new questions found while planning (section 7).
- **Needs** under a PR means: do not build that part until the question is answered.
- **Proposed** means a suggestion, not a decision.

## 1. What the code means for this plan

| Code on `main` | Effect |
|---|---|
| `PermissionsGuard` only sees permissions from `user_roles`, with no project | A project role would be refused. Task routes use no `@RequirePermissions`; my service checks access. |
| `user_roles` is keyed by (user, role) and scoped by a division name | Project roles go in `project_members`, as approved. I do not use `ScopeGuard`. |
| `permissions` has `id`, `code`, `module`, `action`; codes look like `users:manage` | My seed must fill `module` and `action`. Codes are document style, such as `task.read` (temporary default). |
| Global `ValidationPipe` answers 400 for unknown fields | T-20 and T-21 expect 422. The update DTO declares `reviewerId` and `statusId`, and their snake_case forms, so the service can reject them with 422. No shared change. |
| Errors are `{success, statusCode, error, message, path, timestamp}`; lists use `page`/`pageSize` | Differs from 03 (problem+json, cursor). I follow the code (temporary default). |
| `IAuditWriter.write` cannot join a transaction | `activity_events` is written in the same transaction as the change. The audit write follows the commit and can be lost if it fails. |
| The notification event subscriber sends to the **actor** | I call `INotificationPublisher.publish` with the right recipient and emit no `task.*` events until Developer 1 fixes routing. |
| `users` has no `org_id`, and there is no employee table | One-row `organizations` table, as approved. Employee data is Q13. |
| `ITaskLinkPort`, `ISearchableSourcePort`, `IEmployeeDirectoryPort` are stubs waiting for "Dev 2" | The brief names only the last one. See N8. |

## 2. Phases and PRs

Every PR also meets this: branch from up-to-date `main`; allowed **and** refused cases tested; audit and activity entries tested; Swagger updated; lint, format check, type check, tests and build pass; schema changes in a new migration, shown to you before the PR.

Integration tests call my seed function themselves, so CI needs no change.

**Every PR with an endpoint follows the existing API style** (temporary default for Q20, unconfirmed): camelCase fields, `page`/`pageSize`, the current error format. Field names written in snake_case below come from the documents.

### Phase 1: foundations

**PR 1.1: tables and reference data.** `organizations`, `projects`, `project_members`, `task_lists`, `task_types`, `workflows`, `statuses`; `prisma/seed-tasks.ts`. **Merged (PR #10).**
- Migration applies to an empty database and CI's schema diff is clean.
- Seed creates one organization, the types Feature and Release, and one default workflow with exactly one initial status.
- Seed can run twice without duplicates.
- No foreign keys to `users`, and no change to Developer 1's models.
- Still open: Q17. The waiting-approval status name is temporary.

**PR 1.2: roles, permissions and access service.** `ProjectAccessService`, role and grant seed.
- Seeds MANAGER and VIEWER; SUPER_ADMIN counts as admin, EMPLOYEE as member.
- Grants for my resources match 05 section 3.
- Admin passes without membership. A non-member without admin is refused (O-9).
- Conditional grants (05 C1–C4) are enforced on the record, not by the role.
- Uses the temporary defaults for Q20, N1, N2 and N3 (unconfirmed). Nothing else blocks it.
- MANAGER is marked privileged (MFA required); VIEWER, PROJECT_ADMIN and PROJECT_MEMBER are not.
- PROJECT_ADMIN and PROJECT_MEMBER hold grants only, and are ignored if found in `user_roles`. A project `viewer` gets the VIEWER grants only, unless an admin.
- `criteria.unlock` is not granted while Q2 is open. Codes for unassigned features (Q11) are not seeded.
- No endpoint on `main` assigns roles to users, so MANAGER and VIEWER can only be assigned in the database. For Developer 1.

**PR 1.3: employee directory.** Section 4.2.
- `getByUserId` returns real data or `null`, never a made-up profile.
- `isUserInDivision` returns `false` when unknown.
- `GET /users/me` still works for a user with no employee record.
- Needs: Q13, and your OK to edit `contracts.module.ts`.

### Phase 2: create, read, list, update, delete

**PR 2.1: create and read.** `tasks`, `activity_events`; `POST /tasks`, `GET /tasks/{id}`.
- Server sets the initial status; a client cannot choose it.
- List and project must match.
- Setting an assignee also needs `task.assign`. Reviewer equal to assignee gives 422.
- VIEW cannot create (T-16). Non-member cannot read.
- `acceptance_criteria` is rejected until PR 5.1, not silently dropped.
- A task must have a type (temporary default, N6).
- A start date after the due date, or a viewer as assignee or reviewer, gives 400. PR 2.3 and 6.4 must apply the same rules.
- Uses the temporary defaults for Q9, Q18, N5, N9 and N12 (unconfirmed). Nothing else blocks it.

**PR 2.2: list.** `GET /tasks` with the API file filters.
- Returns only tasks in the caller's projects; admin sees all (T-24).
- A filter naming another project returns nothing from it.
- Soft-deleted tasks are excluded.
- Needs: PR 2.1.

**PR 2.3: update and delete.** `PATCH`, `DELETE /tasks/{id}`.
- Missing `If-Match` is refused; a stale one gives 409 (T-23).
- `reviewer_id` or `status_id` gives 422 (T-20, T-21).
- Changing assignee needs `task.assign`; assigning the reviewer gives 422.
- Delete is soft and needs `task.delete`.
- Assignee and reviewer must be project members (temporary default, N5).
- Needs: N11.

**PR 2.4: assignment notice and task link.**
- The new assignee, not the actor, is notified.
- `taskExists` is `false` for unknown and deleted tasks.
- Needs: N8, and your OK to edit `contracts.module.ts`.

### Phase 3: status, cancel, reopen

**PR 3.1: transitions.** `transition_rules`, `gate_rules`; `POST /tasks/{id}/status`.
- Only listed transitions are allowed; a required reason is enforced.
- Entering a done status with an unmet QA or approval gate gives 409. Until Phases 6 and 7 exist, a gated task **cannot** be completed.
- Status, activity event and version change together or not at all.
- Needs: Q4, Q11, Q17, Q19, N4, N11.

**PR 3.2: cancel and reopen.**
- Reason required. EMPLOYEE and project member only on tasks they created or are assigned to (C1).
- Reopen increments `reopen_count`.
- Needs: N4.

Phase 3 must not be released before Q19 is answered: with no gate rules, Feature and Release tasks would complete with no QA or approval.

### Phase 4: subtasks, comments, history

**PR 4.1: subtasks.** `GET`, `POST /tasks/{id}/subtasks`.
- Subtask takes the parent's project and list.
- Needs `task.subtask.create`; access follows the parent's project.
- Needs: N11.

**PR 4.2: comments.** `task_comments`; `GET`, `POST /tasks/{id}/comments`.
- Threaded; `parent_id` must belong to the same task.
- VIEW can read but not post.
- Edit and delete wait for API gap G6.
- Needs: PR 2.1.

**PR 4.3: history.** `GET /tasks/{id}/history`, recent activity on the task.
- Paginated, newest first, needs `activity.read.task`.
- No endpoint edits or deletes history.
- Uses the temporary default for Q18 (unconfirmed).

### Phase 5: acceptance criteria

**PR 5.1: criteria and locking.** `GET`, `PUT`, and criteria on create.
- Locks in the same transaction that first moves the task to an active status.
- `PUT` on locked criteria gives 409 (T-07).
- Needs: Q2.

**PR 5.2: change requests.**
- Member can request (T-08) but not decide (T-09).
- Approval creates a new version and keeps the old one (T-10).
- A request can be decided once.
- Needs: Q10 (only for a requester who holds the decide permission).

**PR 5.3: mark met.**
- Changes `met` only, including on locked criteria.
- Needs: Q3, N13.

### Phase 6: reviews, QA gate, reviewer change

**PR 6.1: create and read reviews.** `reviews`, `review_comments` (with `parent_id`).
- Create, get, per-task list and `GET /reviews`, all limited to the caller's projects.
- Reviewer cannot be the assignee (default rule).
- Needs: Q5, Q7, Q22.

**PR 6.2: complete and comment.**
- Only the named reviewer, or an admin with an override audit entry (C4).
- A completed review cannot change.
- Needs: Q5, Q22, N4.

**PR 6.3: QA gate.**
- QA required and not passed blocks Approval and Done with 409 (T-11).
- A missing result blocks; it never passes.
- Needs: Q12, Q19, Q22.

**PR 6.4: change reviewer.** `PATCH /tasks/{id}/reviewer`.
- Needs `task.reviewer.change` (T-03) and a reason (T-05); writes an activity event (T-04).
- Equal to assignee gives 422 (T-06). Old and new reviewer are notified.
- Uses the temporary default for Q9 (unconfirmed): before work starts `task.update` is enough; after that `task.reviewer.change`. `PATCH /tasks/{id}` still rejects the reviewer (T-20).

### Phase 7: approvals

**PR 7.1: request, read, cancel.** `approval_requests`.
- Requester can cancel their own; others per C3.
- Needs: Q4.

**PR 7.2: decisions.** `task_approval_decisions` model.
- Returns **200** (T-13, T-15).
- Non-approver gets 403 (T-12). Requester gets 403, admin included (T-14).
- Admin override is audited as an override (T-15).
- Reject and changes requested need a comment.
- Decisions have no update or delete path (T-22).
- Needs: Q4, Q5, Q7, N4.

**PR 7.3: approval gates.**
- Entering the waiting-approval status creates the request (01 W2).
- Done without an approved request gives 409.
- Needs: Q4, Q17, Q19, Q22.

**PR 7.4: gate skip.** API gap G2.
- Reason and `workflow.gate.skip` required (T-17); skip is audited (T-18).
- Needs: Q6, Q11.

## 3. Permission tests (05 section 9)

| Test | Expects | PR |
|---|---|---|
| T-01 member edits own assigned task | 200 | 2.3 |
| T-02 member edits task in unjoined project | 403 | 2.3 |
| T-03 member changes reviewer | 403 | 6.4 |
| T-04 project admin changes reviewer with reason | 200 + activity | 6.4 |
| T-05 same, no reason | 422 | 6.4 |
| T-06 reviewer equals assignee | 422 | 6.4 (also 2.1, 2.3) |
| T-07 member edits locked criteria | 409 | 5.1 |
| T-08 member creates change request | 201 | 5.2 |
| T-09 member decides own change request | 403 | 5.2 |
| T-10 project admin decides change request | 200, version up | 5.2 |
| T-11 done with QA required, not passed | 409 | 6.3 (fails closed from 3.1) |
| T-12 decision by non-approver | 403 | 7.2 |
| T-13 decision by named approver | 200 | 7.2 |
| T-14 decision by requester | 403 | 7.2 |
| T-15 admin override | 200 + audit | 7.2 |
| T-16 viewer creates task | 403 | 2.1 |
| T-17 member skips gate | 403 | 7.4 (blocked: Q6, Q11) |
| T-18 project admin skips gate | 200 + audit | 7.4 (blocked: Q6, Q11) |
| T-19 member reads `/audit` | 403 | Developer 1. `GET /audit` exists and needs `audit:view`. |
| T-20 `PATCH` with `reviewer_id` | 422 | 2.3 |
| T-21 `PATCH` with `status_id` | 422 | 2.3 |
| T-22 delete an approval decision | impossible | 7.2 |
| T-23 stale `If-Match` | 409 | 2.3 |
| T-24 project member reads another project's task | 403 | 2.1, 2.2 |

## 4. Interfaces

### 4.1 Needed

```ts
// Exists (Developer 1)
IAuditWriter.write(input: AuditRecordInput): Promise<void>
INotificationPublisher.publish(input: NotificationInput): Promise<void>
AuthenticatedUser { userId; roles: string[]; permissions: string[]; /* ... */ }
IStorageService   // only when attachments are built

// Missing (Developer 3). Proposed, pending Q12
interface IQaResultPort {
  getLatest(taskId: string): Promise<
    { outcome: 'passed' | 'failed'; completedAt: Date } | null  // null blocks the gate
  >;
}
```

Also needed from Developer 1:

- Notification recipient routing fixed.
- Categories for reviewer change and criteria requests. `NotificationCategory` has none.

### 4.2 Provided: `IEmployeeDirectoryPort` (early, PR 1.3)

Existing contract in `src/contracts/interfaces.ts`:

```ts
interface IEmployeeDirectoryPort {
  getByUserId(userId: string): Promise<EmployeeProfileSummary | null>;
  isUserInDivision(userId: string, division: string): Promise<boolean>;
}
// EmployeeProfileSummary: employeeId, userId, fullName, jobTitle, division,
// department, reportingManagerName (nullable), contactPhone? (nullable)
```

| Change | Needed? |
|---|---|
| Method signatures | No. |
| New provider, `src/directory/` | Yes. |
| `contracts.module.ts`: remove the stub binding; my global `DirectoryModule` provides the token | Yes. Shared code, needs your OK. |
| `app.module.ts`: register the module | Yes, allowed. |
| Stub behaviour | The stub puts every user in "Engineering". Only `GET /users/me` calls the port today, and only `getByUserId`. |
| Data | **Missing.** `fullName` is in `users`. Job title, division, department, manager and phone are in no table on `main` or in 02. |

The data is Q13. I propose no employee tables until it is answered. If some fields will never exist, the contract would need them nullable, which Developer 1 must agree.

### 4.3 Provided: others

```ts
// Exist as stubs (N8)
ITaskLinkPort.taskExists(taskId: string): Promise<boolean>
ISearchableSourcePort.search(query: string, requesterUserId: string): Promise<SearchResultItem[]>
  // must return only tasks in the requester's projects

// Proposed: "final task state" for Developer 3
interface ITaskStatePort {
  getState(taskId: string): Promise<{
    taskId: string; projectId: string; statusName: string;
    statusCategory: 'not_started' | 'active' | 'done' | 'closed';
    completedAt: Date | null;
  } | null>;
}

// Internal to my module
interface IProjectAccessService {
  resolve(userId: string, projectId: string): Promise<
    { isAdmin: boolean; isMember: boolean; permissions: ReadonlySet<string> }
  >;
  assertCan(userId: string, projectId: string, permission: string): Promise<void>;
}
```

## 5. Schema changes

All additive. Based on 02 with the approved changes: no foreign keys to `users`, IDs and columns in the repo's `@db.Uuid` / `@map` style, soft deletes.

| PR | Tables | Difference from 02 |
|---|---|---|
| 1.1 | `organizations`, `projects`, `project_members`, `task_lists`, `task_types`, `workflows`, `statuses` | `statuses.is_initial` (approved). `departments` left out (Q11), so no `projects.department_id` yet. |
| 2.1 | `tasks`, `activity_events` | My own activity table. No `audit_logs`; Developer 1's `audit_events` is used. |
| 2.1 | `idempotency_keys` (proposed) | New. N9. |
| 3.1 | `transition_rules`, `gate_rules` | `gate_rules` approver columns depend on Q4. |
| 4.2 | `task_comments` | Replaces 02 `comments` (approved). |
| 5.1, 5.2 | `acceptance_criteria`, `acceptance_criteria_items`, `criteria_change_requests` | Proposed: unique (task, version). |
| 6.1 | `reviews`, `review_comments` | `parent_id` (approved). Delete rule: Q5. |
| 7.1, 7.2 | `approval_requests`, `approval_decisions` | Delete rule: Q5. Approver shape: Q4. |

Use plain indexes instead of 02's partial indexes, which Prisma's schema cannot describe.

### Avoiding the `ApprovalDecision` clash

`main` has `enum ApprovalDecision { APPROVED REJECTED }` and model `DocumentApproval`. Both stay untouched.

| 02 | Prisma name | Database name |
|---|---|---|
| `approval_requests` | `model TaskApprovalRequest` | `approval_requests` |
| `approval_decisions` | `model TaskApprovalDecision` | `approval_decisions` |
| request status | `enum TaskApprovalStatus` | same |
| decision value | `enum TaskApprovalOutcome` (approved, rejected, changes requested) | same |

The existing enum cannot be reused: it has no "changes requested". The API keeps the field name `decision`. No table clashes with `document_approvals`.

The other clash, `Comment` (discussions), is avoided with `model TaskComment`.

## 6. Conflicts and gaps

### 6.1 API file

| # | Gap | Proposed fix |
|---|---|---|
| G1 | `POST /approvals/{id}/decisions` returns 201; T-13 and T-15 expect 200 | **Correct the file to 200.** Build 200. |
| G2 | No gate-skip endpoint | `POST /tasks/{id}/gate-skips` `{gate, reason}`, `workflow.gate.skip` (Q6, Q11) |
| G3 | No way to mark a criterion met once locked | `PATCH /tasks/{id}/acceptance-criteria/items/{itemId}` `{met}` (Q3) |
| G4 | Review comments can be posted but not listed | `GET /reviews/{id}/comments`, `review.read` |
| G5 | No project, member, list or status lookups, so a client cannot find a `status_id` | Add `GET` for projects, members, lists and workflow statuses, then writes (N7) |
| G6 | Comment edit and delete permissions have no endpoints | `PATCH`, `DELETE /tasks/{id}/comments/{commentId}` |
| G7 | `approval.reassign` and `review.reassign` have no endpoints | `PATCH /approvals/{id}/approver`, `PATCH /reviews/{id}/reviewer`, both with a reason |
| G8 | 05 O-7 corrects a review by cancelling it; no cancel exists, nor a cancelled status | `POST /reviews/{id}/cancel` `{reason}` and a `cancelled` status (Q5) |
| G9 | Review outcomes have no "request changes" | Keep three outcomes; `failed` sends the task back (N4) |
| G10 | No rule for the status a reopened task returns to | State it in the workflow (N4) |
| G11 | `Task` omits `completed_at`, `cancelled_at`, `cancel_reason`, `reopen_count` | Add them |
| G12 | `Activity` has no field for the reason | Add `metadata` |
| G13 | `Approval` shows no decision, comment or decider | Add `decisions[]` |
| G14 | `Idempotency-Key` has no defined behaviour | Same key and body replays the response; different body gives 409 (N9) |
| G15 | 429 listed; the repo has no rate limiting | Leave to a shared, global change (N10) |

Also differing from 03: the file returns `assignee_id` and `reviewer_id`, while 03 section 3 shows objects with `display_name`. I propose correcting 03 or adding the objects. The file's snake_case names, cursor pages and errors also need changing to the existing style (temporary default).

03 also lists attachments, custom fields, task types, gate rules and workflow editing. They are in none of the seven phases (Q11).

### 6.2 Documents, brief and code

- The brief says a task includes its history. 03 section 3 and 02 say full history is never in the task response. Q18 stays open.
- 05 section 1 combines all roles. An EMPLOYEE added to a project as `viewer` would keep member write permissions (N2). The temporary default makes project viewers read-only.
- 05 grants MGR `audit.read`; on `main` only SUPER_ADMIN has `audit:view`. For Developer 1.
- 02 gives permissions a text key and roles an `org_id`. `main` differs, and Developer 1's tables are kept.
- 01 FR-1.1 requires SSO; `main` has password and MFA login. Developer 1's; the temporary default keeps the code.
- A task with no type would match no gate rule and skip every gate (N6).

## 7. Open questions

### 7.1 Every existing question, checked against the code

| Q | What the code shows | Status | Affects |
|---|---|---|---|
| 1 Project scope | No project concept yet | Answered | — |
| 2 Direct unlock | Nothing | Open | 5.1 |
| 3 Marking met | Nothing | Open | 5.3 |
| 4 Approvers | Document approvals let anyone with the permission decide; no named approver | Open | 3.1, 7.1–7.3 |
| 5 Immutable records | Document approvals cascade on delete | Open | 6.1, 6.2, 7.2 |
| 6 Gate skip | Nothing | Open | 7.4 |
| 7 Self-review and self-approval settings | `system_settings` could hold the org setting; the project setting needs a column | Open. The default (prohibited) can be built; the override cannot. | 6.1, 7.2 |
| 8 Review comment threads | No review table yet | Answered | — |
| 9 Reviewer before start | Nothing | Temporary default, unconfirmed: the creator or anyone who may edit the task. ("PM" in 01 FR-8.1 is not a role in 05.) | 2.1, 6.4 |
| 10 Deciding own change request | Nothing | Open | 5.2 |
| 11 Ownership | No departments or custom fields; no job scheduler for SLA escalation | Open | 1.1, 3.1, 7.4 |
| 12 Who decides QA passed | Only a `qa.completed` event name, with no payload | Open | 6.3 |
| 13 Employee data | `users.employee_id` points at no table | Open | 1.3 |
| 14 `user_roles` key | `main` keys on (user, role), so the problem does not occur. One role cannot be held for two divisions. | Developer 1. No effect on me. | — |
| 15 `/audit` | `GET /audit` exists | Settled in code. Tell Developer 1 to add it to 03. | — |
| 16 Schedule | Nothing | Open | How many PRs ship |
| 17 Pending Manager Approval | Nothing | Open | 1.1, 3.1, 7.3 |
| 18 History in the task | Nothing | Temporary default, unconfirmed: last 5 events on request; full history separate | 2.1, 4.3 |
| 19 Task types and gates | Nothing | Types settled for Phase 1; gates open | 3.1, 6.3, 7.3 |
| 20 Documents or code | They differ on codes, naming, pagination, errors and login | Temporary default, unconfirmed: code style, document codes | See 7.2 |
| 21 404 or 403 | Another user's notification gives 404; T-02 and T-24 expect 403 | Answered: 403 (05 T-02, T-24) | 2.1–2.3, every read |
| 22 Self-review, approver, stale passes | Document approval does not block self-approval | Open (defaults in 01 and 05 block self) | 6.1–6.3, 7.3 |

### 7.2 Q20: temporary defaults

Approved as temporary; not confirmed by the lead.

| Choice | Documents | Code | PRs | Default |
|---|---|---|---|---|
| Permission codes | `task.read` | `users:manage` | 1.2 and every check after it | Documents |
| Field names | `snake_case` | `camelCase` | 2.1 onwards | Code |
| Pagination | cursor | `page`/`pageSize` | 2.2, 4.1–4.3, 6.1, 7.1 | Code |
| Errors | problem+json | envelope | All endpoints | Code |
| Validation status | 422 | 400 | All endpoints (rules tested in 05 use 422 either way) | Code; 422 for the rules 05 tests |
| Login | SSO | password + MFA | None of mine | Code |

`/api/v1` is settled by the brief.

### 7.3 New questions

| N | Question | Suggested | Affects |
|---|---|---|---|
| N1 | Where do project admin and project member grants live? | `roles` rows used only for grants, ignored if found in `user_roles`. **Temporary default.** | 1.2 |
| N2 | Should a project `viewer` be read-only even with an EMPLOYEE org role? | Yes, except admins. **Temporary default.** | 1.2 |
| N3 | Are MANAGER and VIEWER privileged (MFA required)? | MANAGER yes, VIEWER no. **Temporary default.** | 1.2 |
| N4 | Which transitions exist, who may make each, which need a reason? Where do failed review, rejected approval and reopen send the task? From which statuses can it be cancelled? | Lead to approve a table before PR 3.1 | 3.1, 3.2, 6.2, 7.2 |
| N5 | Must assignee and reviewer be project members? | Yes. **Temporary default.** | 2.1, 2.3 |
| N6 | May a task have no type? | Require a type. **Temporary default.** | 2.1 |
| N7 | Who builds project, member and list endpoints, and when? Without them only the seed creates projects. | Me, as a PR after 2.3 | Real use of Phase 2 |
| N8 | Are `ITaskLinkPort` and task search mine? | Yes, both | 2.4, later search PR |
| N9 | How should `Idempotency-Key` behave, and where is it stored? | G14 and a new table. **Temporary default.** | All POSTs |
| N10 | Who builds rate limiting? | Developer 1, globally | None |
| N11 | May a task with open subtasks be completed or deleted? How deep can subtasks go? | Block both; one level | 2.3, 3.1, 4.1 |
| N12 | Do tasks need a priority default? | `none`. **Temporary default.** | 2.1 |
| N13 | May criteria be marked met by anyone with the permission, or only the assignee? | Anyone with the permission (05) | 5.3 |

## 8. What can start

1. **PR 1.1** is merged. The status name (Q17) is still temporary.
2. **PR 1.2** can start, on temporary defaults.
3. **PR 2.1** can start, on temporary defaults. PR 2.3 also needs N11.
4. **Phase 3** also needs Q4, Q11, Q19 and N4.

Ask the technical lead first: **Q17, N4, Q19**, and to confirm the temporary defaults. Q13 goes early too, because it blocks the employee directory.
