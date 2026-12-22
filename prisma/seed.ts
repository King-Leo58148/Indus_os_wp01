import { PermissionAction, PrismaClient, UserStatus } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import {
  ADMIN_ROLE as ADMIN_ROLE_NAME,
  IDENTITY_PERMISSIONS,
  MANAGER_ROLE,
  MEMBER_ROLE as MEMBER_ROLE_NAME,
  VIEWER_ROLE,
} from '../src/rbac/identity-permissions';
import { PRODUCT_PERMISSIONS } from '../src/products/product-permissions';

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
    // 'roles:manage' and 'audit:view' are superseded by 'role.read'/'role.manage'
    // and 'audit.read' below (Permissions Matrix v1 naming) — no longer seeded,
    // but left in any already-migrated database rather than deleted.
    { code: 'documents:view', module: 'documents', action: PermissionAction.VIEW, description: 'View documents' },
    { code: 'documents:create', module: 'documents', action: PermissionAction.CREATE, description: 'Upload documents' },
    { code: 'documents:approve', module: 'documents', action: PermissionAction.APPROVE, description: 'Approve documents' },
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

  // MANAGER/VIEWER are shared org-level roles — also upserted by
  // prisma/seed-access.ts (Dev 2's project-scoped grants). Both scripts use
  // `update: {}` so whichever runs first wins; this just makes the Identity
  // & Governance grants below independent of run order.
  const managerRole = await prisma.role.upsert({
    where: { name: MANAGER_ROLE },
    update: {},
    create: {
      name: MANAGER_ROLE,
      description: 'Division or team head (privileged, MFA required)',
      isPrivileged: true,
      isSystem: true,
    },
  });

  const viewerRole = await prisma.role.upsert({
    where: { name: VIEWER_ROLE },
    update: {},
    create: {
      name: VIEWER_ROLE,
      description: 'Read-only',
      isPrivileged: false,
      isSystem: true,
    },
  });

  // Identity, organization, audit, notification, webhook and reporting
  // catalog from Indus_PM_05_Permissions_Matrix.txt — see
  // src/rbac/identity-permissions.ts for the full role-grant table.
  const identityRoleIds = new Map<string, string>([
    [ADMIN_ROLE_NAME, adminRole.id],
    [MANAGER_ROLE, managerRole.id],
    [MEMBER_ROLE_NAME, employeeRole.id],
    [VIEWER_ROLE, viewerRole.id],
  ]);
  for (const [code, action, grantedTo] of IDENTITY_PERMISSIONS) {
    const permission = await prisma.permission.upsert({
      where: { code },
      update: {},
      create: { code, action, module: code.split('.')[0] },
    });
    await prisma.rolePermission.createMany({
      data: grantedTo
        .filter((name) => name !== ADMIN_ROLE_NAME) // SUPER_ADMIN already gets every permission below
        .map((name) => ({ roleId: identityRoleIds.get(name)!, permissionId: permission.id })),
      skipDuplicates: true,
    });
  }

  for (const [code, action, grantedTo] of PRODUCT_PERMISSIONS) {
    const permission = await prisma.permission.upsert({
      where: { code },
      update: {},
      create: { code, action, module: 'products' },
    });
    await prisma.rolePermission.createMany({
      data: grantedTo
        .filter((name) => name !== ADMIN_ROLE_NAME)
        .map((name) => ({ roleId: identityRoleIds.get(name)!, permissionId: permission.id })),
      skipDuplicates: true,
    });
  }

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
