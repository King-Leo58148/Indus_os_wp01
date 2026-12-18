import { ForbiddenException } from '@nestjs/common';
import { ProjectMemberRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from './project-access.service';
import { PERMISSIONS, READ_ONLY_PERMISSIONS, VIEWER_ROLE } from './project-permissions';

// Every role is wrongly given write grants here, to show what the service
// refuses whatever the database holds.
const grants = ['task.read', 'task.create', 'users:manage'].map((code) => ({
  permission: { code },
}));

function setup(membership: ProjectMemberRole | null, projectExists = true) {
  const prisma = {
    project: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          projectExists ? { members: membership ? [{ role: membership }] : [] } : null,
        ),
    },
    rolePermission: { findMany: jest.fn().mockResolvedValue(grants) },
  };
  return {
    prisma,
    service: new ProjectAccessService(prisma as unknown as PrismaService),
  };
}

const user = (...roles: string[]) => ({ userId: 'user-1', roles });
const rolesQueried = (prisma: ReturnType<typeof setup>['prisma']) =>
  prisma.rolePermission.findMany.mock.calls[0][0].where.role.name.in;

describe('ProjectAccessService', () => {
  it('lets an admin act without membership', async () => {
    const { service } = setup(null);

    await expect(
      service.assertCan(user('SUPER_ADMIN'), 'p1', 'task.delete'),
    ).resolves.toBeUndefined();
  });

  it('refuses a non-member, whatever their organization role', async () => {
    const { service, prisma } = setup(null);

    await expect(
      service.assertCan(user('EMPLOYEE', 'MANAGER'), 'p1', 'task.read'),
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.rolePermission.findMany).not.toHaveBeenCalled();
  });

  it('refuses everyone on a missing or deleted project, admins included', async () => {
    const { service } = setup(ProjectMemberRole.ADMIN, false);

    await expect(
      service.assertCan(user('SUPER_ADMIN'), 'p1', 'task.read'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('combines organization and project grants for a member', async () => {
    const { service, prisma } = setup(ProjectMemberRole.MEMBER);

    await expect(
      service.assertCan(user('EMPLOYEE'), 'p1', 'task.create'),
    ).resolves.toBeUndefined();
    expect(rolesQueried(prisma)).toEqual(['EMPLOYEE', 'PROJECT_MEMBER']);
  });

  it('ignores grant-only roles found on the user', async () => {
    const { service, prisma } = setup(ProjectMemberRole.MEMBER);

    await service.resolve(user('PROJECT_ADMIN', 'EMPLOYEE'), 'p1');

    expect(rolesQueried(prisma)).toEqual(['EMPLOYEE', 'PROJECT_MEMBER']);
  });

  it.each([
    ['a project viewer', ProjectMemberRole.VIEWER, ['EMPLOYEE', 'MANAGER']],
    ['an organization viewer added as member', ProjectMemberRole.MEMBER, ['VIEWER']],
    ['an organization viewer added as admin', ProjectMemberRole.ADMIN, ['VIEWER']],
    [
      'a viewer who is also an employee',
      ProjectMemberRole.MEMBER,
      ['VIEWER', 'EMPLOYEE'],
    ],
  ])('keeps %s read-only', async (_name, membership, roles) => {
    const { service, prisma } = setup(membership);

    const access = await service.resolve(user(...roles), 'p1');

    expect([...access.permissions]).toEqual(['task.read']);
    expect(rolesQueried(prisma)).toEqual([VIEWER_ROLE]);
    await expect(service.assertCan(user(...roles), 'p1', 'task.create')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('never returns codes from outside the tasks module', async () => {
    const { service } = setup(ProjectMemberRole.MEMBER);

    const access = await service.resolve(user('EMPLOYEE'), 'p1');

    expect(access.permissions.has('users:manage')).toBe(false);
  });
});

describe('ProjectAccessService.assignmentBlock', () => {
  const block = (membership: ProjectMemberRole | null, ...roles: string[]) => {
    const prisma = {
      projectMember: {
        findUnique: jest.fn().mockResolvedValue(membership ? { role: membership } : null),
      },
      userRole: {
        findMany: jest.fn().mockResolvedValue(roles.map((name) => ({ role: { name } }))),
      },
    };
    const service = new ProjectAccessService(prisma as unknown as PrismaService);
    return service.assignmentBlock('user-2', 'p1');
  };

  it.each([
    ['a member', ProjectMemberRole.MEMBER, ['EMPLOYEE'], null],
    ['a project admin', ProjectMemberRole.ADMIN, ['MANAGER'], null],
    ['someone outside the project', null, ['EMPLOYEE'], 'NOT_MEMBER'],
    ['an admin outside the project', null, ['SUPER_ADMIN'], 'NOT_MEMBER'],
    ['a project viewer', ProjectMemberRole.VIEWER, ['EMPLOYEE'], 'VIEWER'],
    ['an organization viewer', ProjectMemberRole.MEMBER, ['VIEWER'], 'VIEWER'],
    ['a viewer and employee', ProjectMemberRole.ADMIN, ['VIEWER', 'EMPLOYEE'], 'VIEWER'],
    ['an admin listed as viewer', ProjectMemberRole.VIEWER, ['SUPER_ADMIN'], null],
  ])('answers for %s', async (_name, membership, roles, expected) => {
    await expect(block(membership, ...roles)).resolves.toBe(expected);
  });
});

describe('project permissions', () => {
  it('gives the VIEWER role exactly the read permissions', () => {
    const viewer = PERMISSIONS.filter(([, , roles]) =>
      (roles as readonly string[]).includes(VIEWER_ROLE),
    ).map(([code]) => code);

    expect(viewer).toEqual([...READ_ONLY_PERMISSIONS]);
  });

  it('does not define criteria.unlock while question 2 is open', () => {
    expect(PERMISSIONS.map(([code]) => code as string)).not.toContain('criteria.unlock');
  });
});

describe('ProjectAccessService.readableProjectIds', () => {
  // Each project the user belongs to, with the role they hold there.
  function setupMemberships(memberships: Record<string, ProjectMemberRole>) {
    const prisma = {
      projectMember: {
        findMany: jest
          .fn()
          .mockResolvedValue(
            Object.keys(memberships).map((projectId) => ({ projectId })),
          ),
      },
      project: {
        findFirst: jest.fn(({ where }: { where: { id: string } }) =>
          Promise.resolve({ members: [{ role: memberships[where.id] }] }),
        ),
      },
      rolePermission: { findMany: jest.fn().mockResolvedValue(grants) },
    };
    return {
      prisma,
      service: new ProjectAccessService(prisma as unknown as PrismaService),
    };
  }

  it('answers "all" for an admin, without looking at memberships', async () => {
    const { service, prisma } = setupMemberships({});

    await expect(service.readableProjectIds(user('SUPER_ADMIN'))).resolves.toBe('all');
    expect(prisma.projectMember.findMany).not.toHaveBeenCalled();
  });

  it('lists the projects a member belongs to, and only those that are not deleted', async () => {
    const { service, prisma } = setupMemberships({
      p1: ProjectMemberRole.MEMBER,
      p2: ProjectMemberRole.ADMIN,
    });

    await expect(service.readableProjectIds(user('EMPLOYEE'))).resolves.toEqual([
      'p1',
      'p2',
    ]);
    expect(prisma.projectMember.findMany.mock.calls[0][0].where).toEqual({
      userId: 'user-1',
      project: { deletedAt: null },
    });
  });

  it('includes projects where the user is a viewer, who may read', async () => {
    const { service } = setupMemberships({ p1: ProjectMemberRole.VIEWER });

    await expect(service.readableProjectIds(user('EMPLOYEE'))).resolves.toEqual(['p1']);
    await expect(service.readableProjectIds(user(VIEWER_ROLE))).resolves.toEqual(['p1']);
  });

  it('leaves out a project where task.read is not granted', async () => {
    const { service, prisma } = setupMemberships({ p1: ProjectMemberRole.MEMBER });
    prisma.rolePermission.findMany.mockResolvedValue([
      { permission: { code: 'task.create' } },
    ]);

    await expect(service.readableProjectIds(user('EMPLOYEE'))).resolves.toEqual([]);
  });

  it('answers an empty list for a user with no memberships', async () => {
    const { service } = setupMemberships({});

    await expect(service.readableProjectIds(user('EMPLOYEE'))).resolves.toEqual([]);
  });
});

describe('ProjectAccessService.isLead', () => {
  function setupLead(role: ProjectMemberRole | null) {
    const prisma = {
      projectMember: {
        findUnique: jest.fn().mockResolvedValue(role ? { role } : null),
      },
    };
    return {
      prisma,
      service: new ProjectAccessService(prisma as unknown as PrismaService),
    };
  }

  it.each([['SUPER_ADMIN'], ['MANAGER']])(
    'counts %s as a lead without a lookup',
    async (role) => {
      const { service, prisma } = setupLead(null);

      await expect(service.isLead(user('EMPLOYEE', role), 'p1')).resolves.toBe(true);
      expect(prisma.projectMember.findUnique).not.toHaveBeenCalled();
    },
  );

  it('counts a project admin as a lead', async () => {
    const { service } = setupLead(ProjectMemberRole.ADMIN);

    await expect(service.isLead(user('EMPLOYEE'), 'p1')).resolves.toBe(true);
  });

  it.each([ProjectMemberRole.MEMBER, ProjectMemberRole.VIEWER, null])(
    'does not count a project %s as a lead',
    async (role) => {
      const { service } = setupLead(role);

      await expect(service.isLead(user('EMPLOYEE'), 'p1')).resolves.toBe(false);
    },
  );

  it('looks the membership up for this user and project', async () => {
    const { service, prisma } = setupLead(ProjectMemberRole.MEMBER);

    await service.isLead(user('EMPLOYEE'), 'p1');

    expect(prisma.projectMember.findUnique).toHaveBeenCalledWith({
      where: { projectId_userId: { projectId: 'p1', userId: 'user-1' } },
      select: { role: true },
    });
  });
});

describe('ProjectAccessService.canInOrganisation', () => {
  function setupOrg(granted: boolean) {
    const prisma = {
      rolePermission: {
        findFirst: jest.fn().mockResolvedValue(granted ? { roleId: 'r' } : null),
      },
    };
    return {
      prisma,
      service: new ProjectAccessService(prisma as unknown as PrismaService),
    };
  }

  it('lets an admin through without reading grants', async () => {
    const { service, prisma } = setupOrg(false);
    expect(await service.canInOrganisation(user('SUPER_ADMIN'), 'project.create')).toBe(
      true,
    );
    expect(prisma.rolePermission.findFirst).not.toHaveBeenCalled();
  });

  it('asks the database for the organisation roles only, not project roles', async () => {
    const { service, prisma } = setupOrg(true);
    expect(
      await service.canInOrganisation(user('MANAGER', 'PROJECT_ADMIN'), 'project.create'),
    ).toBe(true);
    expect(prisma.rolePermission.findFirst).toHaveBeenCalledWith({
      where: {
        role: { name: { in: ['MANAGER'] }, deletedAt: null },
        permission: { code: 'project.create' },
      },
      select: { roleId: true },
    });
  });

  it('refuses when no organisation role holds the grant', async () => {
    const { service } = setupOrg(false);
    expect(await service.canInOrganisation(user('EMPLOYEE'), 'project.create')).toBe(
      false,
    );
  });

  it('refuses a write to an organisation viewer whatever the database says', async () => {
    const { service, prisma } = setupOrg(true);
    expect(
      await service.canInOrganisation(user('VIEWER', 'MANAGER'), 'project.create'),
    ).toBe(false);
    expect(prisma.rolePermission.findFirst).not.toHaveBeenCalled();
  });

  it('refuses someone with only project roles', async () => {
    const { service, prisma } = setupOrg(true);
    expect(await service.canInOrganisation(user('PROJECT_ADMIN'), 'project.create')).toBe(
      false,
    );
    expect(prisma.rolePermission.findFirst).not.toHaveBeenCalled();
  });
});
