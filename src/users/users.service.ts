import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NotificationCategory, UserStatus } from '@prisma/client';
import { createHash, randomBytes } from 'crypto';
import {
  IAuditWriter,
  IEmailSender,
  IEmployeeDirectoryPort,
} from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { NotificationPreferencesDto } from '../notifications/dto/notifications.dto';
import { PrismaService } from '../prisma/prisma.service';
import { InviteUserDto, UpdateUserStatusDto } from './dto/users.dto';

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Inject(CONTRACTS_TOKENS.EMPLOYEE_DIRECTORY_PORT)
    private readonly employeeDirectory: IEmployeeDirectoryPort,
    @Inject(CONTRACTS_TOKENS.EMAIL_SENDER)
    private readonly emailSender: IEmailSender,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
  ) {}

  async getMe(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        userRoles: {
          include: {
            role: {
              include: {
                rolePermissions: { include: { permission: true } },
              },
            },
          },
        },
      },
    });

    if (!user || user.deletedAt) {
      throw new NotFoundException('User not found');
    }

    const employeeProfile = await this.employeeDirectory.getByUserId(userId);

    return {
      id: user.id,
      email: user.email,
      username: user.username,
      fullName: user.fullName,
      status: user.status,
      timezone: user.timezone,
      notificationPreferences: user.notificationPreferences,
      employeeId: user.employeeId,
      employeeProfile,
      roles: user.userRoles.map((ur) => ({
        name: ur.role.name,
        scopeDivision: ur.scopeDivision,
      })),
    };
  }

  async inviteUser(actorId: string, dto: InviteUserDto) {
    const existing = await this.prisma.user.findUnique({
      where: { email: dto.email },
    });
    if (existing && !existing.deletedAt) {
      throw new ConflictException('A user with this email already exists');
    }

    const roleName = dto.roleName ?? 'EMPLOYEE';
    const role = await this.prisma.role.findUnique({
      where: { name: roleName },
    });
    if (!role || role.deletedAt) {
      throw new NotFoundException(`Role "${roleName}" not found`);
    }

    const rawToken = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const ttlHours = this.config.get<number>('INVITATION_TTL_HOURS', 48);

    const user = await this.prisma.user.create({
      data: {
        email: dto.email,
        fullName: dto.fullName,
        status: UserStatus.PENDING_ACTIVATION,
        activationTokenHash: tokenHash,
        activationTokenExpiresAt: new Date(Date.now() + ttlHours * 3600 * 1000),
        employeeId: dto.employeeId ?? null,
        userRoles: {
          create: {
            roleId: role.id,
            scopeDivision: dto.scopeDivision ?? null,
            assignedBy: actorId,
          },
        },
      },
    });

    await this.emailSender.send({
      to: user.email,
      subject: 'Welcome to Indus OS — Activate Your Account',
      textBody: `Activate your account using this token (expires in ${ttlHours}h): ${rawToken}`,
    });

    await this.auditWriter.write({
      actorId,
      actionType: 'USER_INVITE',
      affectedEntity: 'users',
      affectedRecordId: user.id,
      newValue: { email: user.email, roleName, scopeDivision: dto.scopeDivision },
      result: 'SUCCESS',
    });

    return {
      id: user.id,
      email: user.email,
      status: user.status,
      expiresAt: user.activationTokenExpiresAt,
    };
  }

  async updateStatus(
    actorId: string,
    targetUserId: string,
    dto: UpdateUserStatusDto,
  ) {
    const existing = await this.prisma.user.findUnique({
      where: { id: targetUserId },
    });
    if (!existing || existing.deletedAt) {
      throw new NotFoundException('User not found');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id: targetUserId },
        data: {
          status: dto.status,
          deletedAt: dto.status === UserStatus.ARCHIVED ? new Date() : null,
        },
      });

      if (
        dto.status === UserStatus.SUSPENDED ||
        dto.status === UserStatus.ARCHIVED
      ) {
        await tx.session.updateMany({
          where: { userId: targetUserId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }

      return user;
    });

    await this.auditWriter.write({
      actorId,
      actionType: 'USER_STATUS_CHANGE',
      affectedEntity: 'users',
      affectedRecordId: targetUserId,
      previousValue: { status: existing.status },
      newValue: { status: updated.status },
      result: 'SUCCESS',
    });

    return {
      id: updated.id,
      email: updated.email,
      status: updated.status,
    };
  }

  async revokeSession(
    actorId: string,
    targetUserId: string,
    sessionId: string,
  ): Promise<{ success: true }> {
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, userId: targetUserId },
    });
    if (!session) {
      throw new NotFoundException('Session not found');
    }

    await this.prisma.session.update({
      where: { id: sessionId },
      data: { revokedAt: new Date() },
    });

    await this.auditWriter.write({
      actorId,
      actionType: 'SESSION_REVOKE',
      affectedEntity: 'sessions',
      affectedRecordId: sessionId,
      sessionId,
      result: 'SUCCESS',
    });

    return { success: true };
  }

  async updateNotificationPreferences(
    userId: string,
    dto: NotificationPreferencesDto,
  ): Promise<{ mutedCategories: NotificationCategory[]; emailOptOutCategories: NotificationCategory[] }> {
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: {
        notificationPreferences: {
          mutedCategories: dto.mutedCategories,
          emailOptOutCategories: dto.emailOptOutCategories ?? [],
        },
      },
    });
    return user.notificationPreferences as {
      mutedCategories: NotificationCategory[];
      emailOptOutCategories: NotificationCategory[];
    };
  }
}
