import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { UserStatus } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { createHash } from 'crypto';
import { AuthService } from './auth.service';

describe('AuthService', () => {
  const mockPrisma = {
    user: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    session: {
      create: jest.fn(),
      updateMany: jest.fn(),
    },
    $transaction: jest.fn(),
  };

  const mockJwtService = {
    signAsync: jest.fn().mockResolvedValue('signed-token'),
    verifyAsync: jest.fn(),
  };

  const mockConfig = {
    get: jest.fn((_key: string, fallback: unknown) => fallback),
  };

  const mockAuditWriter = { write: jest.fn() };
  const mockEmailSender = { send: jest.fn() };

  let service: AuthService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new AuthService(
      mockPrisma as never,
      mockJwtService as unknown as JwtService,
      mockConfig as unknown as ConfigService,
      mockAuditWriter,
      mockEmailSender,
    );
  });

  it('rejects suspended users on login', async () => {
    const hash = await bcrypt.hash('ValidPass!123', 4);
    mockPrisma.user.findFirst.mockResolvedValue({
      id: 'user-1',
      email: 'suspended@indus-os.local',
      passwordHash: hash,
      status: UserStatus.SUSPENDED,
      failedLoginAttempts: 0,
      lockedUntil: null,
      userRoles: [],
      mfaMethods: [],
    });

    await expect(
      service.login({
        identifier: 'suspended@indus-os.local',
        password: 'ValidPass!123',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('requires MFA challenge for privileged accounts', async () => {
    const hash = await bcrypt.hash('ValidPass!123', 4);
    mockPrisma.user.findFirst.mockResolvedValue({
      id: 'admin-1',
      email: 'admin@indus-os.local',
      passwordHash: hash,
      status: UserStatus.ACTIVE,
      failedLoginAttempts: 0,
      lockedUntil: null,
      userRoles: [{ role: { isPrivileged: true, deletedAt: null } }],
      mfaMethods: [],
    });

    const result = await service.login({
      identifier: 'admin@indus-os.local',
      password: 'ValidPass!123',
    });

    expect(result).toEqual(
      expect.objectContaining({
        mfaRequired: true,
        mfaChallengeToken: 'signed-token',
      }),
    );
  });

  it('rejects expired password reset tokens', async () => {
    const rawToken = 'expired-token-123';
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');

    mockPrisma.user.findFirst.mockResolvedValue({
      id: 'user-2',
      resetTokenHash: tokenHash,
      resetTokenExpiresAt: new Date(Date.now() - 60_000),
    });

    await expect(
      service.confirmPasswordReset({
        token: rawToken,
        newPassword: 'NewSecurePassword!2026',
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
