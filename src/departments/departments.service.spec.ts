import { ConflictException, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DepartmentsService } from './departments.service';

function uniqueConstraintError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: '5.22.0',
  });
}

describe('DepartmentsService', () => {
  const mockPrisma = {
    organization: { findFirst: jest.fn() },
    department: { create: jest.fn(), findMany: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
  };
  let service: DepartmentsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new DepartmentsService(mockPrisma as never);
  });

  describe('create', () => {
    it('creates a department under the (single) organization', async () => {
      mockPrisma.organization.findFirst.mockResolvedValue({ id: 'org-1' });
      mockPrisma.department.create.mockResolvedValue({ id: 'dept-1', name: 'Engineering' });

      const result = await service.create({ name: 'Engineering' });

      expect(mockPrisma.department.create).toHaveBeenCalledWith({
        data: { orgId: 'org-1', name: 'Engineering' },
      });
      expect(result).toEqual({ id: 'dept-1', name: 'Engineering' });
    });

    it('throws a clear 500 when no organization is configured', async () => {
      mockPrisma.organization.findFirst.mockResolvedValue(null);

      await expect(service.create({ name: 'Engineering' })).rejects.toThrow(
        InternalServerErrorException,
      );
      expect(mockPrisma.department.create).not.toHaveBeenCalled();
    });

    it('maps a duplicate name to 409', async () => {
      mockPrisma.organization.findFirst.mockResolvedValue({ id: 'org-1' });
      mockPrisma.department.create.mockRejectedValue(uniqueConstraintError());

      await expect(service.create({ name: 'Engineering' })).rejects.toThrow(ConflictException);
    });
  });

  describe('findAll', () => {
    it('excludes soft-deleted departments', async () => {
      mockPrisma.department.findMany.mockResolvedValue([{ id: 'dept-1' }]);

      const result = await service.findAll();

      expect(mockPrisma.department.findMany).toHaveBeenCalledWith({
        where: { deletedAt: null },
        orderBy: { name: 'asc' },
      });
      expect(result).toEqual([{ id: 'dept-1' }]);
    });
  });

  describe('update', () => {
    it('throws 404 for a missing or soft-deleted department', async () => {
      mockPrisma.department.findFirst.mockResolvedValue(null);

      await expect(service.update('missing', { name: 'New' })).rejects.toThrow(NotFoundException);
      expect(mockPrisma.department.update).not.toHaveBeenCalled();
    });

    it('renames an existing department', async () => {
      mockPrisma.department.findFirst.mockResolvedValue({ id: 'dept-1' });
      mockPrisma.department.update.mockResolvedValue({ id: 'dept-1', name: 'New' });

      const result = await service.update('dept-1', { name: 'New' });

      expect(mockPrisma.department.update).toHaveBeenCalledWith({
        where: { id: 'dept-1' },
        data: { name: 'New' },
      });
      expect(result).toEqual({ id: 'dept-1', name: 'New' });
    });
  });

  describe('remove', () => {
    it('throws 404 for a missing department', async () => {
      mockPrisma.department.findFirst.mockResolvedValue(null);

      await expect(service.remove('missing')).rejects.toThrow(NotFoundException);
      expect(mockPrisma.department.update).not.toHaveBeenCalled();
    });

    it('soft-deletes an existing department', async () => {
      mockPrisma.department.findFirst.mockResolvedValue({ id: 'dept-1' });
      mockPrisma.department.update.mockResolvedValue({});

      await service.remove('dept-1');

      expect(mockPrisma.department.update).toHaveBeenCalledWith({
        where: { id: 'dept-1' },
        data: { deletedAt: expect.any(Date) },
      });
    });
  });
});
