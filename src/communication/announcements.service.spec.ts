import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AnnouncementsService } from './announcements.service';

function uniqueConstraintError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: '5.22.0',
  });
}

describe('AnnouncementsService', () => {
  const mockPrisma = {
    announcement: { create: jest.fn(), findMany: jest.fn(), count: jest.fn(), findUnique: jest.fn() },
    announcementAcknowledgment: { create: jest.fn() },
  };
  let service: AnnouncementsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new AnnouncementsService(mockPrisma as never);
  });

  describe('create', () => {
    it('creates an announcement with the caller as author', async () => {
      mockPrisma.announcement.create.mockResolvedValue({ id: 'ann-1' });

      await service.create('author-1', { title: 'Hi', body: 'Body text' });

      expect(mockPrisma.announcement.create).toHaveBeenCalledWith({
        data: { title: 'Hi', body: 'Body text', authorUserId: 'author-1', targetDivision: undefined },
      });
    });
  });

  describe('findAll', () => {
    it('paginates and includes the acknowledgment count', async () => {
      mockPrisma.announcement.findMany.mockResolvedValue([{ id: 'ann-1' }]);
      mockPrisma.announcement.count.mockResolvedValue(1);

      const result = await service.findAll({ page: 1, pageSize: 20 });

      expect(result).toEqual({ items: [{ id: 'ann-1' }], total: 1, page: 1, pageSize: 20 });
    });
  });

  describe('acknowledge', () => {
    it('records an acknowledgment for an existing announcement', async () => {
      mockPrisma.announcement.findUnique.mockResolvedValue({ id: 'ann-1' });
      mockPrisma.announcementAcknowledgment.create.mockResolvedValue({});

      const result = await service.acknowledge('user-1', 'ann-1');

      expect(mockPrisma.announcementAcknowledgment.create).toHaveBeenCalledWith({
        data: { announcementId: 'ann-1', userId: 'user-1' },
      });
      expect(result).toEqual({ acknowledged: true });
    });

    it('throws NotFoundException for a nonexistent announcement', async () => {
      mockPrisma.announcement.findUnique.mockResolvedValue(null);

      await expect(service.acknowledge('user-1', 'missing')).rejects.toThrow(NotFoundException);
    });

    it('is idempotent: acknowledging twice returns the same result instead of throwing', async () => {
      mockPrisma.announcement.findUnique.mockResolvedValue({ id: 'ann-1' });
      mockPrisma.announcementAcknowledgment.create.mockRejectedValue(uniqueConstraintError());

      const result = await service.acknowledge('user-1', 'ann-1');

      expect(result).toEqual({ acknowledged: true });
    });
  });
});
