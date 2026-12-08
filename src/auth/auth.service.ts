import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { MfaType, UserStatus } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { createHash, randomBytes } from 'crypto';
import { authenticator } from 'otplib';
import { IAuditWriter, IEmailSender } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import { JwtPayload } from '../rbac/auth-user.interface';
import {
  ActivateAccountDto,
  LoginDto,
  MfaEnrollDto,
  MfaVerifyDto,
  PasswordResetConfirmDto,
  PasswordResetRequestDto,
} from './dto/auth.dto';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
    @Inject(CONTRACTS_TOKENS.EMAIL_SENDER)
    private readonly emailSender: IEmailSender,
  ) {}

  async login(dto: LoginDto, sourceIp?: string, userAgent?: string) {
    const user = await this.prisma.user.findFirst({
      where: {
        deletedAt: null,
        OR: [{ email: dto.identifier }, { username: dto.identifier }],
      },
      include: {
        userRoles: { include: { role: true } },
        mfaMethods: true,
      },
    });

    if (!user || !user.passwordHash) {
      throw new UnauthorizedException('Invalid credentials');
    }

    if (user.status !== UserStatus.ACTIVE) {
      await this.auditWriter.write({
        actorId: user.id,
        actionType: 'AUTH_LOGIN',
        affectedEntity: 'users',
        affectedRecordId: user.id,
        sourceIp,
        result: 'DENIED',
      });
      throw new ForbiddenException('Account is suspended or pending activation');
    }

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      throw new ForbiddenException('Account is temporarily locked. Try again later.');
    }

    const passwordValid = await bcrypt.compare(dto.password, user.passwordHash);
    if (!passwordValid) {
      const maxAttempts = this.config.get<number>('MAX_FAILED_LOGIN_ATTEMPTS', 5);
      const lockMinutes = this.config.get<number>('LOCKOUT_DURATION_MINUTES', 15);
      const nextAttempts = user.failedLoginAttempts + 1;
      const lockedUntil =
        nextAttempts >= maxAttempts
          ? new Date(Date.now() + lockMinutes * 60 * 1000)
          : null;

      await this.prisma.user.update({
        where: { id: user.id },
        data: { failedLoginAttempts: nextAttempts, lockedUntil },
      });

      await this.auditWriter.write({
        actorId: user.id,
        actionType: 'AUTH_LOGIN',
        affectedEntity: 'users',
        affectedRecordId: user.id,
        sourceIp,
        result: 'FAILURE',
      });
      throw new UnauthorizedException('Invalid credentials');
    }

    await this.prisma.user.update({
      where: { id: user.id },
      data: { failedLoginAttempts: 0, lockedUntil: null },
    });

    const isPrivileged = user.userRoles.some(
      (ur) => !ur.role.deletedAt && ur.role.isPrivileged,
    );
    const activeTotp = user.mfaMethods.find(
      (m) => m.type === MfaType.TOTP && m.isEnabled,
    );

    if (isPrivileged || activeTotp) {
      const mfaChallengeToken = await this.jwtService.signAsync(
        { sub: user.id, purpose: 'mfa_challenge' },
        { expiresIn: '5m' },
      );
      return {
        mfaRequired: true,
        mfaEnrolled: Boolean(activeTotp),
        mfaChallengeToken,
      };
    }

    return this.createSessionAndTokens(
      user.id,
      user.email,
      false,
      dto.rememberDevice ?? false,
      dto.deviceName,
      sourceIp,
      userAgent,
    );
  }

  async enrollMfa(dto: MfaEnrollDto) {
    let challenge: { sub: string; purpose: string };
    try {
      challenge = await this.jwtService.verifyAsync(dto.mfaChallengeToken);
    } catch {
      throw new UnauthorizedException('Invalid or expired MFA challenge');
    }

    if (challenge.purpose !== 'mfa_challenge') {
      throw new UnauthorizedException('Invalid MFA challenge token');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: challenge.sub },
      include: { mfaMethods: true },
    });
    if (!user || user.deletedAt || user.status !== UserStatus.ACTIVE) {
      throw new UnauthorizedException('User account is not active');
    }

    const existingEnabled = user.mfaMethods.find(
      (m) => m.type === MfaType.TOTP && m.isEnabled,
    );
    if (existingEnabled) {
      throw new BadRequestException('MFA is already enrolled for this account');
    }

    const secret = authenticator.generateSecret();
    await this.prisma.mfaMethod.upsert({
      where: { userId_type: { userId: user.id, type: MfaType.TOTP } },
      update: { secretEncrypted: secret, isEnabled: false, verifiedAt: null },
      create: {
        userId: user.id,
        type: MfaType.TOTP,
        secretEncrypted: secret,
        isEnabled: false,
      },
    });

    const otpauthUrl = authenticator.keyuri(user.email, 'IndusOS', secret);
    return { secret, otpauthUrl };
  }

  async verifyMfa(dto: MfaVerifyDto, sourceIp?: string, userAgent?: string) {
    let challenge: { sub: string; purpose: string };
    try {
      challenge = await this.jwtService.verifyAsync(dto.mfaChallengeToken);
    } catch {
      throw new UnauthorizedException('Invalid or expired MFA challenge');
    }

    if (challenge.purpose !== 'mfa_challenge') {
      throw new UnauthorizedException('Invalid MFA challenge token');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: challenge.sub },
      include: { mfaMethods: true },
    });
    if (!user || user.deletedAt || user.status !== UserStatus.ACTIVE) {
      throw new UnauthorizedException('User account is not active');
    }

    const totp = user.mfaMethods.find((m) => m.type === MfaType.TOTP);
    if (!totp) {
      throw new BadRequestException('MFA is not enrolled for this account');
    }

    const isValid = authenticator.verify({
      token: dto.code,
      secret: totp.secretEncrypted,
    });
    if (!isValid) {
      throw new UnauthorizedException('Invalid MFA verification code');
    }

    if (!totp.isEnabled) {
      await this.prisma.mfaMethod.update({
        where: { id: totp.id },
        data: { isEnabled: true, verifiedAt: new Date() },
      });
    }

    return this.createSessionAndTokens(
      user.id,
      user.email,
      true,
      dto.rememberDevice ?? false,
      undefined,
      sourceIp,
      userAgent,
    );
  }

  async logout(userId: string, sessionId: string): Promise<{ success: true }> {
    await this.prisma.session.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    await this.auditWriter.write({
      actorId: userId,
      actionType: 'AUTH_LOGOUT',
      affectedEntity: 'sessions',
      affectedRecordId: sessionId,
      sessionId,
      result: 'SUCCESS',
    });

    return { success: true };
  }

  async requestPasswordReset(
    dto: PasswordResetRequestDto,
  ): Promise<{ message: string }> {
    const user = await this.prisma.user.findFirst({
      where: { email: dto.email, deletedAt: null, status: UserStatus.ACTIVE },
    });

    if (user) {
      const rawToken = randomBytes(32).toString('hex');
      const tokenHash = this.hashToken(rawToken);
      const ttlMinutes = this.config.get<number>('PASSWORD_RESET_TTL_MINUTES', 30);

      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          resetTokenHash: tokenHash,
          resetTokenExpiresAt: new Date(Date.now() + ttlMinutes * 60 * 1000),
        },
      });

      await this.emailSender.send({
        to: user.email,
        subject: 'Indus OS Password Reset',
        textBody: `Use this token to reset your password (expires in ${ttlMinutes}m): ${rawToken}`,
      });
    }

    return {
      message: 'If an active account exists for that email, a reset link has been sent.',
    };
  }

  async confirmPasswordReset(
    dto: PasswordResetConfirmDto,
  ): Promise<{ success: true }> {
    const tokenHash = this.hashToken(dto.token);
    const user = await this.prisma.user.findFirst({
      where: {
        resetTokenHash: tokenHash,
        deletedAt: null,
      },
    });

    if (
      !user ||
      !user.resetTokenExpiresAt ||
      user.resetTokenExpiresAt <= new Date()
    ) {
      throw new BadRequestException('Invalid or expired password reset token');
    }

    const passwordHash = await bcrypt.hash(dto.newPassword, 12);

    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: user.id },
        data: {
          passwordHash,
          resetTokenHash: null,
          resetTokenExpiresAt: null,
          failedLoginAttempts: 0,
          lockedUntil: null,
        },
      }),
      this.prisma.session.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);

    await this.auditWriter.write({
      actorId: user.id,
      actionType: 'AUTH_PASSWORD_RESET',
      affectedEntity: 'users',
      affectedRecordId: user.id,
      result: 'SUCCESS',
    });

    return { success: true };
  }

  async activateAccount(dto: ActivateAccountDto): Promise<{ success: true }> {
    if (!dto.acceptPolicy) {
      throw new BadRequestException('Company policies must be accepted to activate');
    }

    const tokenHash = this.hashToken(dto.token);
    const user = await this.prisma.user.findFirst({
      where: {
        activationTokenHash: tokenHash,
        status: UserStatus.PENDING_ACTIVATION,
        deletedAt: null,
      },
    });

    if (
      !user ||
      !user.activationTokenExpiresAt ||
      user.activationTokenExpiresAt <= new Date()
    ) {
      throw new BadRequestException('Invalid or expired activation token');
    }

    const passwordHash = await bcrypt.hash(dto.password, 12);

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash,
        status: UserStatus.ACTIVE,
        policyAcceptedAt: new Date(),
        activationTokenHash: null,
        activationTokenExpiresAt: null,
      },
    });

    await this.auditWriter.write({
      actorId: user.id,
      actionType: 'AUTH_ACTIVATE',
      affectedEntity: 'users',
      affectedRecordId: user.id,
      result: 'SUCCESS',
    });

    return { success: true };
  }

  private async createSessionAndTokens(
    userId: string,
    email: string,
    mfaVerified: boolean,
    rememberDevice: boolean,
    deviceName?: string,
    sourceIp?: string,
    userAgent?: string,
  ) {
    const refreshTtlSeconds = this.config.get<number>(
      'JWT_REFRESH_TTL_SECONDS',
      604800,
    );
    const rawRefresh = randomBytes(32).toString('hex');
    const session = await this.prisma.session.create({
      data: {
        userId,
        refreshTokenHash: this.hashToken(rawRefresh),
        deviceName: deviceName ?? null,
        rememberDevice,
        ipAddress: sourceIp ?? null,
        userAgent: userAgent ?? null,
        expiresAt: new Date(Date.now() + refreshTtlSeconds * 1000),
      },
    });

    const payload: JwtPayload = {
      sub: userId,
      email,
      sessionId: session.id,
      mfaVerified,
    };

    const accessToken = await this.jwtService.signAsync(payload);

    await this.auditWriter.write({
      actorId: userId,
      actionType: 'AUTH_LOGIN',
      affectedEntity: 'sessions',
      affectedRecordId: session.id,
      sessionId: session.id,
      sourceIp,
      result: 'SUCCESS',
    });

    return {
      mfaRequired: false,
      accessToken,
      sessionId: session.id,
    };
  }

  private hashToken(raw: string): string {
    return createHash('sha256').update(raw).digest('hex');
  }
}
