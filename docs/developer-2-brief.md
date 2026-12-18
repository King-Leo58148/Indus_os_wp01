# Developer 2 brief

## I own
Tasks, status changes, subtasks, comments, task history, acceptance criteria,
reviews, approvals, reviewer control, and the projects, members, lists and
workflows that tasks depend on.

## Others own
- Developer 1: login, roles, audit, notifications, files, events.
- Developer 3: products, GitHub, QA evidence, dashboards.

## Connections
- Need from Developer 1: authentication, current user and permissions, audit writer,
  notification publisher, later file storage.
- Need from Developer 3: QA results.
- Provide: task endpoints, final task state, and the employee directory
  (IEmployeeDirectoryPort) used by Developer 1.
- Shared: prisma/schema.prisma.

## Contracts
In docs/indus-pm/: 01 PRD, 02 Database Schema, 03 API Spec, 04 Phased Backlog,
05 Permissions Matrix, plus my OpenAPI draft. My seven phases are in docs/developer-2-work-split.md.

## Before building
Read docs/developer-2-questions.md. Do not build anything that depends on an
unanswered question. Routes use /api/v1 (the repo), although document 03 says /v1.

## Confirmed by the technical lead
These override the documents where they differ.
- CEO and CTO are admins; division and team heads are managers.
- Only project members can see a project's tasks; admins see all (O-9).
  This settles question 1.
- Reviews and approvals are separate records.
- Tasks can be cancelled, and completed tasks reopened.
- There is a waiting-approval status, and a task includes its history.
- The five documents in docs/indus-pm/ are the current specification.

## Already approved
- Phase 0 is merged (PR #9).
- For Phase 1: use my own seed file, no foreign keys to users, an initial-status flag,
  review_comments.parent_id, and only Feature and Release task types.
- Also for Phase 1:
  - Resolve permissions and membership in my own service.
  - SUPER_ADMIN = admin and EMPLOYEE = member. Seed MANAGER and VIEWER.
    Project roles go in project_members.
  - Add a task_comments table.
  - Use my own activity_events table, plus IAuditWriter.
  - Keep Developer 1's users. Add a one-row organizations table.

## Done when
- My seven phases work.
- The relevant permission tests in section 9 of the permissions matrix pass.
- CI is green, Swagger is updated, and each pull request is reviewed.
