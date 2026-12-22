import { PermissionAction } from '@prisma/client';

const ADMIN_ROLE = 'SUPER_ADMIN';
const MANAGER_ROLE = 'MANAGER';
const EMPLOYEE_ROLE = 'EMPLOYEE';
const VIEWER_ROLE = 'VIEWER';

const EVERYONE = [ADMIN_ROLE, MANAGER_ROLE, EMPLOYEE_ROLE, VIEWER_ROLE];
const ADMIN_MANAGERS = [ADMIN_ROLE, MANAGER_ROLE];

const { VIEW, CREATE, EDIT } = PermissionAction;

export const PRODUCT_PERMISSIONS = [
  ['product.read', VIEW, EVERYONE],
  ['product.create', CREATE, ADMIN_MANAGERS],
  ['product.update', EDIT, ADMIN_MANAGERS],
] as const;
