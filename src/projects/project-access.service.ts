import { ForbiddenException, Injectable } from '@nestjs/common';
import { ProjectMemberRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import {
  ADMIN_ROLE,
  ALL_PERMISSIONS,
  MANAGER_ROLE,
  PROJECT_ADMIN_ROLE,
  PROJECT_MEMBER_ROLE,
  PROJECT_ROLE_GRANTS,
  ProjectPermission,
  READ_ONLY_PERMISSIONS,
  VIEWER_ROLE,
} from './project-permissions';

export type AccessUser = Pick<AuthenticatedUser, 'userId' | 'roles'>;

export interface ProjectAccess {
  isAdmin: boolean;
  isMember: boolean;
  permissions: ReadonlySet<string>;
}

// Viewers only read. Admins are exempt and are handled before this is asked.
const isReadOnly = (projectRole: ProjectMemberRole, orgRoles: string[]) =>
  projectRole === ProjectMemberRole.VIEWER || orgRoles.includes(VIEWER_ROLE);

/** Why a user cannot be given work in a project. */
export type AssignmentBlock = 'NOT_MEMBER' | 'VIEWER';

/** Decides what a user may do in one project. */
@Injectable()
export class ProjectAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async resolve(user: AccessUser, projectId: string): Promise<ProjectAccess> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, deletedAt: null },
      select: { members: { where: { userId: user.userId }, select: { role: true } } },
    });
    // A missing or deleted project gives nobody access, admins included.
    if (!project) {
      return { isAdmin: false, isMember: false, permissions: new Set() };
    }

    const membership = project.members[0];
    const isMember = Boolean(membership);
    if (user.roles.includes(ADMIN_ROLE)) {
      return { isAdmin: true, isMember, permissions: ALL_PERMISSIONS };
    }
    if (!membership) {
      return { isAdmin: false, isMember, permissions: new Set() };
    }

    // A project viewer and an organization viewer are both read-only, whatever
    // other roles they hold.
    const readOnly = isReadOnly(membership.role, user.roles);
    const roleNames = readOnly
      ? [VIEWER_ROLE]
      : [
          ...user.roles.filter(
            (name) => name !== PROJECT_ADMIN_ROLE && name !== PROJECT_MEMBER_ROLE,
          ),
          PROJECT_ROLE_GRANTS[membership.role],
        ];
    const allowed = readOnly ? READ_ONLY_PERMISSIONS : ALL_PERMISSIONS;

    const grants = await this.prisma.rolePermission.findMany({
      where: { role: { name: { in: roleNames }, deletedAt: null } },
      select: { permission: { select: { code: true } } },
    });
    const permissions = new Set(
      grants.map((grant) => grant.permission.code).filter((code) => allowed.has(code)),
    );
    return { isAdmin: false, isMember, permissions };
  }

  /**
   * Whether the user's organisation roles grant a permission that is not tied
   * to one project, such as project.create. Admins hold every permission; an
   * organisation viewer only the read-only ones. Project roles do not count.
   */
  async canInOrganisation(
    user: AccessUser,
    permission: ProjectPermission,
  ): Promise<boolean> {
    if (user.roles.includes(ADMIN_ROLE)) return true;
    if (user.roles.includes(VIEWER_ROLE) && !READ_ONLY_PERMISSIONS.has(permission)) {
      return false;
    }
    const roleNames = user.roles.filter(
      (name) => name !== PROJECT_ADMIN_ROLE && name !== PROJECT_MEMBER_ROLE,
    );
    if (roleNames.length === 0) return false;
    const grant = await this.prisma.rolePermission.findFirst({
      where: {
        role: { name: { in: roleNames }, deletedAt: null },
        permission: { code: permission },
      },
      select: { roleId: true },
    });
    return grant !== null;
  }

  /**
   * The projects whose tasks the user may read: 'all' for an admin, otherwise the
   * IDs of the projects where they hold task.read. Deleted projects are left out
   * of the IDs; the caller must also exclude them when the answer is 'all'.
   */
  async readableProjectIds(user: AccessUser): Promise<'all' | string[]> {
    if (user.roles.includes(ADMIN_ROLE)) return 'all';
    const memberships = await this.prisma.projectMember.findMany({
      where: { userId: user.userId, project: { deletedAt: null } },
      select: { projectId: true },
    });
    const resolved = await Promise.all(
      memberships.map(async ({ projectId }) => ({
        projectId,
        access: await this.resolve(user, projectId),
      })),
    );
    return resolved
      .filter(({ access }) => access.permissions.has('task.read'))
      .map(({ projectId }) => projectId);
  }

  /**
   * Whether the user leads this project: an admin, a manager, or a project admin.
   * The permissions matrix gives these roles cancel and reopen outright; a member
   * only gets them on their own tasks (condition C1). This does not check that the
   * user belongs to the project: assertCan does.
   */
  async isLead(user: AccessUser, projectId: string): Promise<boolean> {
    if (user.roles.includes(ADMIN_ROLE) || user.roles.includes(MANAGER_ROLE)) {
      return true;
    }
    const membership = await this.prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId, userId: user.userId } },
      select: { role: true },
    });
    return membership?.role === ProjectMemberRole.ADMIN;
  }

  /**
   * Whether someone other than the caller may be an assignee or reviewer. Their
   * organization roles are read here, as no interface provides them.
   */
  async assignmentBlock(
    userId: string,
    projectId: string,
  ): Promise<AssignmentBlock | null> {
    const membership = await this.prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId, userId } },
      select: { role: true },
    });
    if (!membership) return 'NOT_MEMBER';

    const userRoles = await this.prisma.userRole.findMany({
      where: { userId, role: { deletedAt: null } },
      select: { role: { select: { name: true } } },
    });
    const orgRoles = userRoles.map((userRole) => userRole.role.name);
    if (orgRoles.includes(ADMIN_ROLE)) return null;
    return isReadOnly(membership.role, orgRoles) ? 'VIEWER' : null;
  }

  /** Throws 403 unless the user holds the permission in this project. */
  async assertCan(
    user: AccessUser,
    projectId: string,
    permission: ProjectPermission,
  ): Promise<void> {
    const access = await this.resolve(user, projectId);
    if (!access.isAdmin && !access.permissions.has(permission)) {
      throw new ForbiddenException(`Missing ${permission} in this project`);
    }
  }
}
