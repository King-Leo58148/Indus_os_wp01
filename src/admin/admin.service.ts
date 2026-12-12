import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { IAuditWriter, IStorageService } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import { CreateRoleDto, UpdateRolePermissionsDto, UpdateSystemSettingsDto } from './dto/admin.dto';

export interface RoleView {
  id: string;
  name: string;
  description: string | null;
  isPrivileged: boolean;
  isSystem: boolean;
  permissions: string[];
}

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONTRACTS_TOKENS.STORAGE_SERVICE)
    private readonly storage: IStorageService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
  ) {}

  private toRoleView(role: {
    id: string;
    name: string;
    description: string | null;
    isPrivileged: boolean;
    isSystem: boolean;
    rolePermissions: { permission: { code: string } }[];
  }): RoleView {
    return {
      id: role.id,
      name: role.name,
      description: role.description,
      isPrivileged: role.isPrivileged,
      isSystem: role.isSystem,
      permissions: role.rolePermissions.map((rp) => rp.permission.code),
    };
  }

  async listRoles(): Promise<RoleView[]> {
    const roles = await this.prisma.role.findMany({
      where: { deletedAt: null },
      orderBy: { name: 'asc' },
      include: { rolePermissions: { include: { permission: true } } },
    });
    return roles.map((role) => this.toRoleView(role));
  }

  async createRole(actorUserId: string, dto: CreateRoleDto): Promise<RoleView> {
    let role;
    try {
      role = await this.prisma.role.create({
        data: {
          name: dto.name,
          description: dto.description,
          isPrivileged: dto.isPrivileged ?? false,
        },
        include: { rolePermissions: { include: { permission: true } } },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException(`Role "${dto.name}" already exists`);
      }
      throw err;
    }

    await this.auditWriter.write({
      actorId: actorUserId,
      actionType: 'ROLE_CREATED',
      affectedEntity: 'roles',
      affectedRecordId: role.id,
      newValue: { name: role.name, isPrivileged: role.isPrivileged },
      result: 'SUCCESS',
      correlationId: randomUUID(),
    });

    return this.toRoleView(role);
  }

  async updateRolePermissions(
    actorUserId: string,
    roleId: string,
    dto: UpdateRolePermissionsDto,
  ): Promise<RoleView> {
    const role = await this.prisma.role.findUnique({ where: { id: roleId } });
    if (!role) {
      throw new NotFoundException('Role not found');
    }

    const permissions = await this.prisma.permission.findMany({
      where: { code: { in: dto.permissionCodes } },
    });
    const foundCodes = new Set(permissions.map((p) => p.code));
    const missing = dto.permissionCodes.filter((code) => !foundCodes.has(code));
    if (missing.length > 0) {
      throw new BadRequestException(`Unknown permission codes: ${missing.join(', ')}`);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.rolePermission.deleteMany({ where: { roleId } });
      if (permissions.length > 0) {
        await tx.rolePermission.createMany({
          data: permissions.map((p) => ({ roleId, permissionId: p.id })),
        });
      }
      return tx.role.findUniqueOrThrow({
        where: { id: roleId },
        include: { rolePermissions: { include: { permission: true } } },
      });
    });

    await this.auditWriter.write({
      actorId: actorUserId,
      actionType: 'ROLE_PERMISSIONS_UPDATED',
      affectedEntity: 'roles',
      affectedRecordId: roleId,
      newValue: { permissionCodes: dto.permissionCodes },
      result: 'SUCCESS',
      correlationId: randomUUID(),
    });

    return this.toRoleView(updated);
  }

  async getHealth() {
    const [database, storage, jobCounts] = await Promise.all([
      this.checkDatabase(),
      this.storage.healthCheck(),
      this.getBackgroundJobSummary(),
    ]);

    return {
      status: database.ok && storage.ok ? 'ok' : 'degraded',
      database,
      storage,
      backgroundJobs: jobCounts,
      timestamp: new Date().toISOString(),
    };
  }

  private async checkDatabase(): Promise<{ ok: boolean; detail?: string }> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return { ok: true };
    } catch (err) {
      return { ok: false, detail: (err as Error).message };
    }
  }

  private async getBackgroundJobSummary() {
    const jobs = await this.prisma.backgroundJob.groupBy({
      by: ['status'],
      _count: { _all: true },
    });
    const recentFailure = await this.prisma.backgroundJob.findFirst({
      where: { status: 'FAILED' },
      orderBy: { createdAt: 'desc' },
    });
    return {
      counts: jobs.reduce<Record<string, number>>((acc, row) => {
        acc[row.status] = row._count._all;
        return acc;
      }, {}),
      mostRecentFailure: recentFailure
        ? { id: recentFailure.id, jobType: recentFailure.jobType, errorMessage: recentFailure.errorMessage }
        : null,
    };
  }

  async listIntegrations() {
    const integrations = await this.prisma.integrationConnection.findMany({
      orderBy: { provider: 'asc' },
    });
    // Never expose credentials: the model stores none, so there is nothing to redact here.
    return integrations.map((i) => ({
      id: i.id,
      provider: i.provider,
      status: i.status,
      lastSyncedAt: i.lastSyncedAt,
      lastError: i.lastError,
    }));
  }

  async getSettings(): Promise<Record<string, unknown>> {
    const rows = await this.prisma.systemSetting.findMany();
    return rows.reduce<Record<string, unknown>>((acc, row) => {
      acc[row.key] = row.value;
      return acc;
    }, {});
  }

  async updateSettings(
    actorUserId: string,
    dto: UpdateSystemSettingsDto,
  ): Promise<Record<string, unknown>> {
    const entries = Object.entries(dto.settings);
    await this.prisma.$transaction(
      entries.map(([key, value]) =>
        this.prisma.systemSetting.upsert({
          where: { key },
          update: { value: value as object, updatedByUserId: actorUserId },
          create: { key, value: value as object, updatedByUserId: actorUserId },
        }),
      ),
    );

    await this.auditWriter.write({
      actorId: actorUserId,
      actionType: 'SYSTEM_SETTINGS_UPDATED',
      affectedEntity: 'system_settings',
      affectedRecordId: entries.map(([key]) => key).join(','),
      newValue: dto.settings,
      result: 'SUCCESS',
      correlationId: randomUUID(),
    });

    return this.getSettings();
  }
}
