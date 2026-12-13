/**
 * Roles, permissions and grants for the tasks module (Developer 2). Only adds
 * rows, so it is safe to run more than once. A grant removed by hand comes back.
 * Run after prisma/seed.ts: npx ts-node prisma/seed-access.ts
 */
import { PrismaClient } from '@prisma/client';
import {
  ADMIN_ROLE,
  MANAGER_ROLE,
  MEMBER_ROLE,
  PERMISSIONS,
  PROJECT_ADMIN_ROLE,
  PROJECT_MEMBER_ROLE,
  VIEWER_ROLE,
} from '../src/projects/project-permissions';

// Developer 2's roles. A privileged role requires MFA at login.
export const ACCESS_ROLES = [
  { name: MANAGER_ROLE, isPrivileged: true, description: 'Division or team head' },
  { name: VIEWER_ROLE, isPrivileged: false, description: 'Read-only' },
  {
    name: PROJECT_ADMIN_ROLE,
    isPrivileged: false,
    description: 'Grants for project admins. Do not assign to users.',
  },
  {
    name: PROJECT_MEMBER_ROLE,
    isPrivileged: false,
    description: 'Grants for project members. Do not assign to users.',
  },
];

export async function seedAccess(prisma: PrismaClient): Promise<void> {
  await prisma.$transaction(
    async (tx) => {
      // Two runs at once would race on the upserts, so the second waits.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('tasks-access-seed'))`;

      for (const role of ACCESS_ROLES) {
        await tx.role.upsert({
          where: { name: role.name },
          update: {},
          create: { ...role, isSystem: true },
        });
        // MFA for managers must hold even if the role already existed.
        if (role.isPrivileged) {
          await tx.role.updateMany({
            where: { name: role.name, isPrivileged: false },
            data: { isPrivileged: true },
          });
        }
      }

      const roles = await tx.role.findMany({
        where: {
          name: {
            in: [ADMIN_ROLE, MEMBER_ROLE, ...ACCESS_ROLES.map((role) => role.name)],
          },
        },
      });
      const roleIds = new Map(roles.map((role) => [role.name, role.id]));
      for (const name of [ADMIN_ROLE, MEMBER_ROLE]) {
        if (!roleIds.has(name)) {
          throw new Error(`Role ${name} is missing. Run prisma/seed.ts first.`);
        }
      }

      for (const [code, action, grantedTo] of PERMISSIONS) {
        const permission = await tx.permission.upsert({
          where: { code },
          update: {},
          create: { code, action, module: code.split('.')[0] },
        });
        await tx.rolePermission.createMany({
          data: grantedTo.map((name) => ({
            roleId: roleIds.get(name)!,
            permissionId: permission.id,
          })),
          skipDuplicates: true,
        });
      }
    },
    { timeout: 30_000 },
  );
}

if (require.main === module) {
  const prisma = new PrismaClient();
  seedAccess(prisma)
    .then(() => console.log('Seeded tasks roles and permissions.'))
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
