import { AuditService } from './audit.service';

describe('AuditService', () => {
  const mockPrisma = {
    auditEvent: { findFirst: jest.fn(), create: jest.fn() },
  };
  let service: AuditService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new AuditService(mockPrisma as never);
  });

  it('creates an audit_events row with the given fields', async () => {
    mockPrisma.auditEvent.findFirst.mockResolvedValue(null);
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
    mockPrisma.auditEvent.findFirst.mockResolvedValue(null);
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

  it('skips the insert when a row with the same correlationId and actionType already exists', async () => {
    mockPrisma.auditEvent.findFirst.mockResolvedValue({ id: 'existing-row' });
    await service.write({
      actorId: 'user-1',
      actionType: 'USER_INVITE',
      affectedEntity: 'users',
      affectedRecordId: 'user-2',
      result: 'SUCCESS',
      correlationId: 'corr-1',
    });
    expect(mockPrisma.auditEvent.create).not.toHaveBeenCalled();
  });
});
