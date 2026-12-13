import { ForbiddenException, Injectable } from '@nestjs/common';
import { ProjectMemberRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import {
  ADMIN_ROLE,
  ALL_PERMISSIONS,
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

/** Decides what a signed-in user may do in one project. */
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
    const readOnly =
      membership.role === ProjectMemberRole.VIEWER || user.roles.includes(VIEWER_ROLE);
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
