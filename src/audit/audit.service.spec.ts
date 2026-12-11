import { Prisma } from '@prisma/client';
import { AuditService } from './audit.service';

function uniqueConstraintError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: '5.22.0',
  });
}

describe('AuditService', () => {
  const mockPrisma = {
    auditEvent: { create: jest.fn() },
  };
  let service: AuditService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new AuditService(mockPrisma as never);
  });

  it('creates an audit_events row with the given fields', async () => {
    mockPrisma.auditEvent.create.mockResolvedValue({});
    await service.write({
      actorId: 'user-1',
      actionType: 'AUTH_LOGIN',
      affectedEntity: 'users',
      affectedRecordId: 'user-1',
      previousValue: { status: 'ACTIVE' },
      newValue: { status: 'SUSPENDED' },
      sourceIp: '127.0.0.1',
      result: 'SUCCESS',
    });
    expect(mockPrisma.auditEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: 'user-1',
        actionType: 'AUTH_LOGIN',
        previousValue: { status: 'ACTIVE' },
        newValue: { status: 'SUSPENDED' },
        result: 'SUCCESS',
      }),
    });
  });

  it('persists a null actorId for system/anonymous actions', async () => {
    mockPrisma.auditEvent.create.mockResolvedValue({});
    await service.write({
      actorId: null,
      actionType: 'AUTH_LOGIN',
      affectedEntity: 'users',
      affectedRecordId: 'unknown',
      result: 'DENIED',
    });
    expect(mockPrisma.auditEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ actorId: null }),
    });
  });

  it('swallows a unique-constraint violation on (correlationId, actionType) as an idempotent no-op', async () => {
    mockPrisma.auditEvent.create.mockRejectedValue(uniqueConstraintError());

    await expect(
      service.write({
        actorId: 'user-1',
        actionType: 'USER_INVITE',
        affectedEntity: 'users',
        affectedRecordId: 'user-2',
        result: 'SUCCESS',
        correlationId: 'corr-1',
      }),
    ).resolves.toBeUndefined();
  });

  it('still throws for a non-unique-constraint database error', async () => {
    mockPrisma.auditEvent.create.mockRejectedValue(new Error('connection lost'));

    await expect(
      service.write({
        actorId: 'user-1',
        actionType: 'USER_INVITE',
        affectedEntity: 'users',
        affectedRecordId: 'user-2',
        result: 'SUCCESS',
        correlationId: 'corr-1',
      }),
    ).rejects.toThrow('connection lost');
  });
});
