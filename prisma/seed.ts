import { PermissionAction, PrismaClient, UserStatus } from '@prisma/client';
import * as bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  const defaultPermissions: Array<{
    code: string;
    module: string;
    action: PermissionAction;
    description: string;
  }> = [
    { code: 'users:view', module: 'users', action: PermissionAction.VIEW, description: 'View user accounts' },
    { code: 'users:invite', module: 'users', action: PermissionAction.CREATE, description: 'Invite new users' },
    { code: 'users:manage', module: 'users', action: PermissionAction.ADMIN, description: 'Activate, suspend, and revoke sessions' },
    { code: 'roles:manage', module: 'admin', action: PermissionAction.ADMIN, description: 'Manage roles and permissions' },
    { code: 'documents:view', module: 'documents', action: PermissionAction.VIEW, description: 'View documents' },
    { code: 'documents:create', module: 'documents', action: PermissionAction.CREATE, description: 'Upload documents' },
    { code: 'documents:approve', module: 'documents', action: PermissionAction.APPROVE, description: 'Approve documents' },
    { code: 'audit:view', module: 'audit', action: PermissionAction.VIEW, description: 'Query audit logs' },
    { code: 'admin:health', module: 'admin', action: PermissionAction.VIEW, description: 'View system health and integrations' },
    { code: 'admin:settings', module: 'admin', action: PermissionAction.ADMIN, description: 'Modify system settings' },
    { code: 'announcements:create', module: 'communication', action: PermissionAction.CREATE, description: 'Publish announcements' },
    { code: 'discussions:create', module: 'communication', action: PermissionAction.CREATE, description: 'Start discussion threads and comment' },
    { code: 'meetings:create', module: 'communication', action: PermissionAction.CREATE, description: 'Schedule meetings and manage action items' },
  ];

  for (const perm of defaultPermissions) {
    await prisma.permission.upsert({
      where: { code: perm.code },
      update: {},
      create: perm,
    });
  }

  const adminRole = await prisma.role.upsert({
    where: { name: 'SUPER_ADMIN' },
    update: {},
    create: {
      name: 'SUPER_ADMIN',
      description: 'Full system administration (privileged, MFA required)',
      isPrivileged: true,
      isSystem: true,
    },
  });

  const employeeRole = await prisma.role.upsert({
    where: { name: 'EMPLOYEE' },
    update: {},
    create: {
      name: 'EMPLOYEE',
      description: 'Standard Indus OS employee',
      isPrivileged: false,
      isSystem: true,
    },
  });

  const allPermissions = await prisma.permission.findMany();
  for (const perm of allPermissions) {
    await prisma.rolePermission.upsert({
      where: {
        roleId_permissionId: {
          roleId: adminRole.id,
          permissionId: perm.id,
        },
      },
      update: {},
      create: {
        roleId: adminRole.id,
        permissionId: perm.id,
      },
    });
  }

  const docView = allPermissions.find((p) => p.code === 'documents:view');
  if (docView) {
    await prisma.rolePermission.upsert({
      where: {
        roleId_permissionId: {
          roleId: employeeRole.id,
          permissionId: docView.id,
        },
      },
      update: {},
      create: {
        roleId: employeeRole.id,
        permissionId: docView.id,
      },
    });
  }

  const adminEmail = process.env.SEED_ADMIN_EMAIL || 'admin@indus-os.local';
  const adminPassword = process.env.SEED_ADMIN_PASSWORD || 'IndusAdmin!2026';
  const passwordHash = await bcrypt.hash(adminPassword, 12);

  const adminUser = await prisma.user.upsert({
    where: { email: adminEmail },
    update: {},
    create: {
      email: adminEmail,
      username: 'admin',
      fullName: 'Indus System Administrator',
      passwordHash,
      status: UserStatus.ACTIVE,
      policyAcceptedAt: new Date(),
    },
  });

  await prisma.userRole.upsert({
    where: {
      userId_roleId: {
        userId: adminUser.id,
        roleId: adminRole.id,
      },
    },
    update: {},
    create: {
      userId: adminUser.id,
      roleId: adminRole.id,
      scopeDivision: null, // Global scope
    },
  });

  console.log(`Seeded SUPER_ADMIN (${adminEmail}) and ${allPermissions.length} permissions.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
