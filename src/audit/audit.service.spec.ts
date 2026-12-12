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
    auditEvent: { create: jest.fn(), findMany: jest.fn(), count: jest.fn() },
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

  describe('findAll', () => {
    it('paginates and applies actorId/affectedEntity/actionType/date-range filters', async () => {
      mockPrisma.auditEvent.findMany.mockResolvedValue([{ id: 'evt-1' }]);
      mockPrisma.auditEvent.count.mockResolvedValue(1);

      const result = await service.findAll({
        page: 2,
        pageSize: 10,
        actorId: 'user-1',
        affectedEntity: 'documents',
        actionType: 'DOCUMENT_APPROVED',
        from: '2026-01-01T00:00:00.000Z',
        to: '2026-01-31T00:00:00.000Z',
      });

      const expectedWhere = {
        actorId: 'user-1',
        affectedEntity: 'documents',
        actionType: 'DOCUMENT_APPROVED',
        createdAt: {
          gte: new Date('2026-01-01T00:00:00.000Z'),
          lte: new Date('2026-01-31T00:00:00.000Z'),
        },
      };
      expect(mockPrisma.auditEvent.findMany).toHaveBeenCalledWith({
        where: expectedWhere,
        orderBy: { createdAt: 'desc' },
        skip: 10,
        take: 10,
      });
      expect(mockPrisma.auditEvent.count).toHaveBeenCalledWith({ where: expectedWhere });
      expect(result).toEqual({ items: [{ id: 'evt-1' }], total: 1, page: 2, pageSize: 10 });
    });

    it('defaults to page 1 / pageSize 20 with no filters when the query is empty', async () => {
      mockPrisma.auditEvent.findMany.mockResolvedValue([]);
      mockPrisma.auditEvent.count.mockResolvedValue(0);

      await service.findAll({});

      expect(mockPrisma.auditEvent.findMany).toHaveBeenCalledWith({
        where: {},
        orderBy: { createdAt: 'desc' },
        skip: 0,
        take: 20,
      });
    });
  });
});
