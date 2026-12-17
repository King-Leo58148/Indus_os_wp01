import { ForbiddenException } from '@nestjs/common';
import { PrismaClient, ProjectMemberRole } from '@prisma/client';
import { randomUUID } from 'crypto';
import { seedAccess } from '../prisma/seed-access';
import { PrismaService } from '../src/prisma/prisma.service';
import { ProjectAccessService } from '../src/projects/project-access.service';
import {
  PERMISSIONS,
  ProjectPermission,
  READ_ONLY_PERMISSIONS,
} from '../src/projects/project-permissions';

// Several suites start the whole app at once, and the default 5 s hook limit is
// too short when the machine is busy.
jest.setTimeout(60_000);

describe('Project access (e2e)', () => {
  const prisma = new PrismaClient();
  const service = new ProjectAccessService(prisma as PrismaService);
  let orgId: string;
  let projectId: string;
  let otherProjectId: string;

  const createProject = async () =>
    (
      await prisma.project.create({
        data: { orgId, name: 'Access', key: randomUUID(), createdBy: randomUUID() },
      })
    ).id;

  // A signed-in user with these organization roles, optionally in the project.
  const userWith = async (roles: string[], membership?: ProjectMemberRole) => {
    const userId = randomUUID();
    if (membership) {
      await prisma.projectMember.create({
        data: { projectId, userId, role: membership },
      });
    }
    return { userId, roles };
  };

  beforeAll(async () => {
    // Developer 1's seed normally creates these two.
    await prisma.role.createMany({
      data: [
        { name: 'SUPER_ADMIN', isPrivileged: true, isSystem: true },
        { name: 'EMPLOYEE', isSystem: true },
      ],
      skipDuplicates: true,
    });
    await seedAccess(prisma);

    ({ id: orgId } = await prisma.organization.create({
      data: { name: 'Access test', slug: randomUUID() },
    }));
    projectId = await createProject();
    otherProjectId = await createProject();
  });

  afterAll(async () => {
    await prisma.project.deleteMany({ where: { orgId } });
    await prisma.organization.delete({ where: { id: orgId } });
    await prisma.$disconnect();
  });

  it('can be seeded again without adding or changing anything', async () => {
    const snapshot = async () => ({
      roles: await prisma.role.findMany({ orderBy: { name: 'asc' } }),
      permissions: await prisma.permission.findMany({ orderBy: { code: 'asc' } }),
      grants: await prisma.rolePermission.findMany({
        orderBy: [{ roleId: 'asc' }, { permissionId: 'asc' }],
      }),
    });
    const before = await snapshot();

    await seedAccess(prisma);

    expect(await snapshot()).toEqual(before);
  });

  it('requires MFA for managers and not for viewers', async () => {
    const roles = await prisma.role.findMany({
      where: { name: { in: ['MANAGER', 'VIEWER'] } },
      orderBy: { name: 'asc' },
    });

    expect(roles.map((r) => [r.name, r.isPrivileged])).toEqual([
      ['MANAGER', true],
      ['VIEWER', false],
    ]);
  });

  it('turns MFA back on for an existing manager role', async () => {
    await prisma.role.update({
      where: { name: 'MANAGER' },
      data: { isPrivileged: false },
    });

    await seedAccess(prisma);

    const manager = await prisma.role.findUnique({ where: { name: 'MANAGER' } });
    expect(manager?.isPrivileged).toBe(true);
  });

  it.each<[string, string[], ProjectMemberRole, ProjectPermission, ProjectPermission]>([
    ['member', ['EMPLOYEE'], 'MEMBER', 'task.create', 'task.delete'],
    ['project admin', ['EMPLOYEE'], 'ADMIN', 'task.reviewer.change', 'project.delete'],
    ['manager in a project', ['MANAGER'], 'MEMBER', 'task.delete', 'project.delete'],
    ['project viewer', ['EMPLOYEE'], 'VIEWER', 'task.read', 'task.create'],
    ['organization viewer', ['VIEWER'], 'VIEWER', 'task.read', 'task.create'],
  ])('allows and refuses a %s', async (_name, roles, membership, yes, no) => {
    const user = await userWith(roles, membership);

    await expect(service.assertCan(user, projectId, yes)).resolves.toBeUndefined();
    await expect(service.assertCan(user, projectId, no)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it.each<ProjectMemberRole>(['MEMBER', 'ADMIN'])(
    'keeps an organization viewer added as project %s read-only',
    async (membership) => {
      const user = await userWith(['VIEWER'], membership);

      const { permissions } = await service.resolve(user, projectId);

      expect([...permissions].sort()).toEqual([...READ_ONLY_PERMISSIONS].sort());
      for (const [code] of PERMISSIONS) {
        if (READ_ONLY_PERMISSIONS.has(code)) continue;
        await expect(service.assertCan(user, projectId, code)).rejects.toThrow(
          ForbiddenException,
        );
      }
    },
  );

  it('refuses a member of another project', async () => {
    const user = await userWith(['EMPLOYEE'], 'MEMBER');

    await expect(service.assertCan(user, otherProjectId, 'task.read')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('lets an admin act in a project without membership', async () => {
    const user = await userWith(['SUPER_ADMIN']);

    await expect(
      service.assertCan(user, otherProjectId, 'task.delete'),
    ).resolves.toBeUndefined();
  });
});
