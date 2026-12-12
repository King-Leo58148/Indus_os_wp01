import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { DocumentsService } from './documents.service';

describe('DocumentsService', () => {
  const mockPrisma = {
    document: {
      create: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
  };
  let service: DocumentsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new DocumentsService(mockPrisma as never);
  });

  describe('create', () => {
    it('creates a DRAFT document owned by the caller', async () => {
      mockPrisma.document.create.mockResolvedValue({
        id: 'doc-1',
        title: 'Policy',
        description: null,
        ownerUserId: 'user-1',
        status: 'DRAFT',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const result = await service.create('user-1', { title: 'Policy' });

      const callArgs = mockPrisma.document.create.mock.calls[0][0];
      expect(callArgs.data.ownerUserId).toBe('user-1');
      expect(callArgs.data.title).toBe('Policy');
      expect(callArgs.data.status).toBeUndefined();
      expect(result.status).toBe('DRAFT');
    });
  });

  describe('findAll', () => {
    it("paginates and includes each document's latest version", async () => {
      const docs = [
        {
          id: 'doc-1',
          title: 'A',
          description: null,
          ownerUserId: 'user-1',
          status: 'DRAFT',
          createdAt: new Date(),
          updatedAt: new Date(),
          versions: [
            {
              versionNumber: 2,
              originalFilename: 'a.pdf',
              mimeType: 'application/pdf',
              sizeBytes: 10,
              createdAt: new Date(),
            },
          ],
        },
      ];
      mockPrisma.document.findMany.mockResolvedValue(docs);
      mockPrisma.document.count.mockResolvedValue(1);

      const result = await service.findAll({ page: 2, pageSize: 5 });

      expect(mockPrisma.document.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 5, take: 5 }),
      );
      expect(result.items[0].latestVersion).toEqual(
        expect.objectContaining({ versionNumber: 2, originalFilename: 'a.pdf' }),
      );
      expect(result.total).toBe(1);
    });

    it('filters by status when provided', async () => {
      mockPrisma.document.findMany.mockResolvedValue([]);
      mockPrisma.document.count.mockResolvedValue(0);

      await service.findAll({ status: 'APPROVED' as never });

      expect(mockPrisma.document.findMany.mock.calls[0][0].where).toEqual(
        expect.objectContaining({ status: 'APPROVED' }),
      );
    });
  });

  describe('findById', () => {
    it('throws NotFoundException when the document does not exist', async () => {
      mockPrisma.document.findUnique.mockResolvedValue(null);

      await expect(service.findById('missing-id')).rejects.toThrow(NotFoundException);
    });
  });

  describe('update', () => {
    it('updates title/description for the owner', async () => {
      mockPrisma.document.findUnique.mockResolvedValue({
        id: 'doc-1',
        ownerUserId: 'user-1',
        versions: [],
      });
      mockPrisma.document.update.mockResolvedValue({
        id: 'doc-1',
        title: 'New title',
        description: 'New desc',
        ownerUserId: 'user-1',
        status: 'DRAFT',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await service.update('user-1', 'doc-1', {
        title: 'New title',
        description: 'New desc',
      });

      expect(mockPrisma.document.update).toHaveBeenCalledWith({
        where: { id: 'doc-1' },
        data: { title: 'New title', description: 'New desc' },
      });
    });

    it('throws ForbiddenException when the caller is not the owner', async () => {
      mockPrisma.document.findUnique.mockResolvedValue({
        id: 'doc-1',
        ownerUserId: 'someone-else',
        versions: [],
      });

      await expect(
        service.update('user-1', 'doc-1', { title: 'New title' }),
      ).rejects.toThrow(ForbiddenException);

      expect(mockPrisma.document.update).not.toHaveBeenCalled();
    });
  });
});
