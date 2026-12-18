import { PermissionAction, ProjectMemberRole } from '@prisma/client';

export const ADMIN_ROLE = 'SUPER_ADMIN';
export const MEMBER_ROLE = 'EMPLOYEE';
export const MANAGER_ROLE = 'MANAGER';
export const VIEWER_ROLE = 'VIEWER';

// These two roles only hold the grants for project roles. A user's project role
// comes from project_members, so finding one in user_roles grants nothing.
export const PROJECT_ADMIN_ROLE = 'PROJECT_ADMIN';
export const PROJECT_MEMBER_ROLE = 'PROJECT_MEMBER';

export const PROJECT_ROLE_GRANTS: Record<ProjectMemberRole, string> = {
  ADMIN: PROJECT_ADMIN_ROLE,
  MEMBER: PROJECT_MEMBER_ROLE,
  VIEWER: VIEWER_ROLE,
};

const ADMIN_ONLY = [ADMIN_ROLE];
const MANAGERS = [ADMIN_ROLE, MANAGER_ROLE];
const LEADS = [...MANAGERS, PROJECT_ADMIN_ROLE];
const WRITERS = [...LEADS, MEMBER_ROLE, PROJECT_MEMBER_ROLE];
const EVERYONE = [...WRITERS, VIEWER_ROLE];

const { VIEW, CREATE, EDIT, DELETE, APPROVE, ADMIN } = PermissionAction;

/**
 * Permissions for the tasks module, following section 3 of the permissions
 * matrix (document 05). A grant says the role may attempt the action; rules
 * about a particular record (conditions C1 to C4, self-approval) are checked
 * where the record is handled.
 *
 * Left out: criteria.unlock (question 2 is open) and features whose ownership
 * is not settled (question 11).
 */
export const PERMISSIONS = [
  ['project.read', VIEW, EVERYONE],
  ['project.create', CREATE, MANAGERS],
  ['project.update', EDIT, LEADS],
  ['project.archive', EDIT, MANAGERS],
  ['project.delete', DELETE, ADMIN_ONLY],
  ['project.member.read', VIEW, EVERYONE],
  ['project.member.add', CREATE, LEADS],
  ['project.member.remove', DELETE, LEADS],
  ['project.member.role.change', EDIT, LEADS],
  ['list.read', VIEW, EVERYONE],
  ['list.create', CREATE, WRITERS],
  ['list.update', EDIT, WRITERS],
  ['list.delete', DELETE, LEADS],
  ['list.reorder', EDIT, WRITERS],
  ['task.read', VIEW, EVERYONE],
  ['task.create', CREATE, WRITERS],
  ['task.update', EDIT, WRITERS],
  ['task.delete', DELETE, LEADS],
  ['task.assign', EDIT, WRITERS],
  ['task.reviewer.change', EDIT, LEADS],
  ['task.status.change', EDIT, WRITERS],
  ['task.reopen', EDIT, WRITERS],
  ['task.cancel', EDIT, WRITERS],
  ['task.move.list', EDIT, WRITERS],
  ['task.subtask.create', CREATE, WRITERS],
  ['task.comment.read', VIEW, EVERYONE],
  ['task.comment.create', CREATE, WRITERS],
  ['task.comment.edit.own', EDIT, WRITERS],
  ['task.comment.delete.own', DELETE, WRITERS],
  ['task.comment.delete.any', DELETE, LEADS],
  ['workflow.read', VIEW, EVERYONE],
  ['workflow.create', CREATE, MANAGERS],
  ['workflow.update', EDIT, MANAGERS],
  ['workflow.delete', DELETE, ADMIN_ONLY],
  ['workflow.transition.manage', ADMIN, MANAGERS],
  ['gate_rule.read', VIEW, EVERYONE],
  ['gate_rule.manage', ADMIN, MANAGERS],
  ['workflow.gate.skip', APPROVE, LEADS],
  ['criteria.read', VIEW, EVERYONE],
  ['criteria.create', CREATE, WRITERS],
  ['criteria.update', EDIT, WRITERS],
  ['criteria.lock', EDIT, LEADS],
  ['criteria.item.mark_met', EDIT, WRITERS],
  ['criteria.change_request.create', CREATE, WRITERS],
  ['criteria.change_request.decide', APPROVE, LEADS],
  ['approval.read', VIEW, EVERYONE],
  ['approval.request.create', CREATE, WRITERS],
  ['approval.decide', APPROVE, WRITERS],
  ['approval.cancel', EDIT, WRITERS],
  ['approval.reassign', EDIT, LEADS],
  ['review.read', VIEW, EVERYONE],
  ['review.create', CREATE, WRITERS],
  ['review.complete', EDIT, WRITERS],
  ['review.comment', CREATE, WRITERS],
  ['review.reassign', EDIT, LEADS],
  ['activity.read.task', VIEW, EVERYONE],
  ['activity.read.project', VIEW, EVERYONE],
] as const;

export type ProjectPermission = (typeof PERMISSIONS)[number][0];

export const ALL_PERMISSIONS: ReadonlySet<string> = new Set(
  PERMISSIONS.map(([code]) => code),
);

// The most a read-only user can ever hold, whatever the VIEWER role is given.
export const READ_ONLY_PERMISSIONS: ReadonlySet<string> = new Set(
  PERMISSIONS.filter(([, action]) => action === VIEW).map(([code]) => code),
);
