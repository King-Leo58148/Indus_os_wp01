import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AdminService } from './admin.service';

function uniqueConstraintError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: '5.22.0',
  });
}

describe('AdminService', () => {
  const mockPrisma = {
    role: {
      findMany: jest.fn(),
      create: jest.fn(),
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
    },
    permission: { findMany: jest.fn() },
    rolePermission: { deleteMany: jest.fn(), createMany: jest.fn() },
    backgroundJob: { groupBy: jest.fn(), findFirst: jest.fn() },
    integrationConnection: { findMany: jest.fn() },
    systemSetting: { findMany: jest.fn(), upsert: jest.fn() },
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
  };
  const mockStorage = { healthCheck: jest.fn() };
  const mockAuditWriter = { write: jest.fn() };
  let service: AdminService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new AdminService(mockPrisma as never, mockStorage as never, mockAuditWriter as never);
  });

  describe('listRoles', () => {
    it('maps rolePermissions to a flat permission code array', async () => {
      mockPrisma.role.findMany.mockResolvedValue([
        {
          id: 'role-1',
          name: 'SUPER_ADMIN',
          description: null,
          isPrivileged: true,
          isSystem: true,
          rolePermissions: [{ permission: { code: 'roles:manage' } }],
        },
      ]);

      const result = await service.listRoles();

      expect(result).toEqual([
        {
          id: 'role-1',
          name: 'SUPER_ADMIN',
          description: null,
          isPrivileged: true,
          isSystem: true,
          permissions: ['roles:manage'],
        },
      ]);
    });
  });

  describe('createRole', () => {
    it('creates the role and writes an audit record', async () => {
      mockPrisma.role.create.mockResolvedValue({
        id: 'role-2',
        name: 'REVIEWER',
        description: null,
        isPrivileged: false,
        isSystem: false,
        rolePermissions: [],
      });

      const result = await service.createRole('admin-1', { name: 'REVIEWER' });

      expect(result.name).toBe('REVIEWER');
      expect(mockAuditWriter.write).toHaveBeenCalledWith(
        expect.objectContaining({ actionType: 'ROLE_CREATED', affectedRecordId: 'role-2' }),
      );
    });

    it('throws ConflictException when the role name already exists', async () => {
      mockPrisma.role.create.mockRejectedValue(uniqueConstraintError());

      await expect(service.createRole('admin-1', { name: 'SUPER_ADMIN' })).rejects.toThrow(
        ConflictException,
      );
      expect(mockAuditWriter.write).not.toHaveBeenCalled();
    });
  });

  describe('updateRolePermissions', () => {
    it('replaces the role permission set and writes an audit record', async () => {
      mockPrisma.role.findUnique.mockResolvedValue({ id: 'role-1' });
      mockPrisma.permission.findMany.mockResolvedValue([{ id: 'perm-1', code: 'audit:view' }]);
      mockPrisma.$transaction.mockImplementation(async (callback: (tx: unknown) => unknown) => {
        const tx = {
          rolePermission: { deleteMany: jest.fn(), createMany: jest.fn() },
          role: {
            findUniqueOrThrow: jest.fn().mockResolvedValue({
              id: 'role-1',
              name: 'AUDITOR',
              description: null,
              isPrivileged: false,
              isSystem: false,
              rolePermissions: [{ permission: { code: 'audit:view' } }],
            }),
          },
        };
        return callback(tx);
      });

      const result = await service.updateRolePermissions('admin-1', 'role-1', {
        permissionCodes: ['audit:view'],
      });

      expect(result.permissions).toEqual(['audit:view']);
      expect(mockAuditWriter.write).toHaveBeenCalledWith(
        expect.objectContaining({ actionType: 'ROLE_PERMISSIONS_UPDATED', affectedRecordId: 'role-1' }),
      );
    });

    it('throws NotFoundException when the role does not exist', async () => {
      mockPrisma.role.findUnique.mockResolvedValue(null);

      await expect(
        service.updateRolePermissions('admin-1', 'missing-role', { permissionCodes: [] }),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws BadRequestException when a permission code is unknown', async () => {
      mockPrisma.role.findUnique.mockResolvedValue({ id: 'role-1' });
      mockPrisma.permission.findMany.mockResolvedValue([]);

      await expect(
        service.updateRolePermissions('admin-1', 'role-1', { permissionCodes: ['not:real'] }),
      ).rejects.toThrow(BadRequestException);
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('getHealth', () => {
    it('reports ok when database and storage both succeed', async () => {
      mockPrisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);
      mockStorage.healthCheck.mockResolvedValue({ ok: true });
      mockPrisma.backgroundJob.groupBy.mockResolvedValue([
        { status: 'SUCCEEDED', _count: { _all: 3 } },
      ]);
      mockPrisma.backgroundJob.findFirst.mockResolvedValue(null);

      const result = await service.getHealth();

      expect(result.status).toBe('ok');
      expect(result.database).toEqual({ ok: true });
      expect(result.storage).toEqual({ ok: true });
      expect(result.backgroundJobs.counts).toEqual({ SUCCEEDED: 3 });
      expect(result.backgroundJobs.mostRecentFailure).toBeNull();
    });

    it('reports degraded when the database check fails', async () => {
      mockPrisma.$queryRaw.mockRejectedValue(new Error('connection refused'));
      mockStorage.healthCheck.mockResolvedValue({ ok: true });
      mockPrisma.backgroundJob.groupBy.mockResolvedValue([]);
      mockPrisma.backgroundJob.findFirst.mockResolvedValue(null);

      const result = await service.getHealth();

      expect(result.status).toBe('degraded');
      expect(result.database.ok).toBe(false);
    });
  });

  describe('listIntegrations', () => {
    it('never includes a credentials field', async () => {
      mockPrisma.integrationConnection.findMany.mockResolvedValue([
        {
          id: 'int-1',
          provider: 'github',
          status: 'CONNECTED',
          lastSyncedAt: null,
          lastError: null,
        },
      ]);

      const result = await service.listIntegrations();

      expect(result[0]).toEqual({
        id: 'int-1',
        provider: 'github',
        status: 'CONNECTED',
        lastSyncedAt: null,
        lastError: null,
      });
    });
  });

  describe('settings', () => {
    it('getSettings folds rows into a key/value map', async () => {
      mockPrisma.systemSetting.findMany.mockResolvedValue([
        { key: 'maintenanceMode', value: false },
      ]);

      const result = await service.getSettings();

      expect(result).toEqual({ maintenanceMode: false });
    });

    it('updateSettings upserts each key and writes an audit record', async () => {
      mockPrisma.$transaction.mockResolvedValue(undefined);
      mockPrisma.systemSetting.findMany.mockResolvedValue([
        { key: 'maintenanceMode', value: true },
      ]);

      const result = await service.updateSettings('admin-1', {
        settings: { maintenanceMode: true },
      });

      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
      expect(mockAuditWriter.write).toHaveBeenCalledWith(
        expect.objectContaining({ actionType: 'SYSTEM_SETTINGS_UPDATED' }),
      );
      expect(result).toEqual({ maintenanceMode: true });
    });
  });
});
