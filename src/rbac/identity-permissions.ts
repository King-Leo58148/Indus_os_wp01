import { PermissionAction } from '@prisma/client';

/**
 * Developer 1's identity, organization, audit, notification, webhook and
 * reporting permission catalog — aligned to section 2/3 of
 * Indus_PM_05_Permissions_Matrix.txt (v1). Role names match the rows already
 * seeded by prisma/seed.ts (SUPER_ADMIN, EMPLOYEE) and prisma/seed-access.ts
 * (MANAGER, VIEWER); the matrix's PROJECT_ADMIN/PROJECT_MEMBER columns are
 * Dev 2's concern and are granted directly in src/projects/project-permissions.ts.
 *
 * Left out of this pass (no endpoint yet — add the grant when the endpoint
 * is built, same convention as src/projects/project-permissions.ts):
 * report.approval_bottlenecks.read, report.qa_pass_rate.read and
 * report.export have catalog entries but nothing calls
 * `@RequirePermissions` with them yet — approval/QA/defect data doesn't
 * exist in the schema, and export format wasn't asked for.
 */
export const ADMIN_ROLE = 'SUPER_ADMIN';
export const MANAGER_ROLE = 'MANAGER';
export const MEMBER_ROLE = 'EMPLOYEE';
export const VIEWER_ROLE = 'VIEWER';

const ADMIN_ONLY = [ADMIN_ROLE];
const ADMIN_MGR = [ADMIN_ROLE, MANAGER_ROLE];
const ADMIN_MGR_MEM = [...ADMIN_MGR, MEMBER_ROLE];
const EVERYONE = [...ADMIN_MGR_MEM, VIEWER_ROLE];

const { VIEW, CREATE, EDIT, DELETE, ADMIN } = PermissionAction;

export const IDENTITY_PERMISSIONS = [
  // Identity & access
  ['user.read.self', VIEW, EVERYONE],
  ['user.read.all', VIEW, EVERYONE],
  ['user.update.self', EDIT, EVERYONE],
  ['user.update.all', EDIT, ADMIN_MGR],
  ['user.role.manage', ADMIN, ADMIN_ONLY],
  ['user.deactivate', EDIT, ADMIN_MGR],
  ['role.read', VIEW, ADMIN_MGR_MEM],
  ['role.manage', ADMIN, ADMIN_ONLY],
  ['permission.read', VIEW, ADMIN_MGR_MEM],
  ['sso.configure', ADMIN, ADMIN_ONLY],
  ['scim.configure', ADMIN, ADMIN_ONLY],
  ['api_token.manage.self', CREATE, ADMIN_MGR_MEM],
  ['api_token.manage.all', ADMIN, ADMIN_ONLY],
  ['session.revoke.all', ADMIN, ADMIN_ONLY],
  // Organization & departments
  // department.* intentionally NOT here: the Developer 1 detailed
  // implementation plan's ownership table assigns "organisation" (divisions/
  // departments/teams/employees) to Developer 2, not Developer 1. See
  // handoffs/SCOPE_RECONCILIATION_PLAN.md §7.
  ['org.read', VIEW, EVERYONE],
  ['org.update', EDIT, ADMIN_ONLY],
  ['org.settings.manage', ADMIN, ADMIN_ONLY],
  // Activity & audit
  ['activity.read.task', VIEW, EVERYONE],
  ['activity.read.project', VIEW, EVERYONE],
  ['activity.read.org', VIEW, ADMIN_MGR],
  ['audit.read', VIEW, ADMIN_MGR],
  ['audit.export', VIEW, ADMIN_ONLY],
  // Notifications
  ['notification.read.self', VIEW, EVERYONE],
  ['notification.preference.manage.self', EDIT, EVERYONE],
  // Webhooks
  ['webhook.read', VIEW, ADMIN_MGR],
  ['webhook.create', CREATE, ADMIN_MGR],
  ['webhook.update', EDIT, ADMIN_MGR],
  ['webhook.delete', DELETE, ADMIN_ONLY],
  ['webhook.delivery.read', VIEW, ADMIN_MGR],
  // Reporting
  ['report.project_health.read', VIEW, EVERYONE],
  ['report.approval_bottlenecks.read', VIEW, ADMIN_MGR_MEM],
  ['report.qa_pass_rate.read', VIEW, ADMIN_MGR_MEM],
  ['report.workload.read', VIEW, ADMIN_MGR_MEM],
  ['report.export', VIEW, ADMIN_MGR],
] as const;

export type IdentityPermission = (typeof IDENTITY_PERMISSIONS)[number][0];
