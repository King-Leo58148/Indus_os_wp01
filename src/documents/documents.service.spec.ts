import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DocumentsService } from './documents.service';

function uniqueConstraintError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: '5.22.0',
  });
}

describe('DocumentsService', () => {
  const mockPrisma = {
    document: {
      create: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    documentVersion: {
      count: jest.fn(),
      create: jest.fn(),
      findFirst: jest.fn(),
    },
    organization: {
      findFirst: jest.fn(),
    },
    $transaction: jest.fn(),
  };
  const mockStorage = {
    upload: jest.fn(),
    getDownloadStream: jest.fn(),
    delete: jest.fn(),
  };
  const mockEventBus = {
    emit: jest.fn(),
  };
  const mockAuditWriter = {
    write: jest.fn(),
  };
  let service: DocumentsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new DocumentsService(
      mockPrisma as never,
      mockStorage as never,
      mockEventBus as never,
      mockAuditWriter as never,
    );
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
        status: 'DRAFT',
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

    it('throws ConflictException when the document is no longer DRAFT', async () => {
      mockPrisma.document.findUnique.mockResolvedValue({
        id: 'doc-1',
        ownerUserId: 'user-1',
        status: 'APPROVED',
        versions: [],
      });

      await expect(
        service.update('user-1', 'doc-1', { title: 'New title' }),
      ).rejects.toThrow(ConflictException);

      expect(mockPrisma.document.update).not.toHaveBeenCalled();
    });
  });

  describe('addVersion', () => {
    const file = {
      buffer: Buffer.from('bytes'),
      originalFilename: 'a.pdf',
      mimeType: 'application/pdf',
    };

    it('uploads the file via IStorageService and creates version 1 for a document with none', async () => {
      mockPrisma.document.findUnique.mockResolvedValue({
        id: 'doc-1',
        ownerUserId: 'user-1',
        status: 'DRAFT',
      });
      mockPrisma.documentVersion.count.mockResolvedValue(0);
      mockStorage.upload.mockResolvedValue({
        key: 'k1',
        originalFilename: 'a.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 5,
      });
      mockPrisma.documentVersion.create.mockResolvedValue({
        versionNumber: 1,
        originalFilename: 'a.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 5,
        createdAt: new Date(),
      });

      await service.addVersion('user-1', 'doc-1', file);

      expect(mockStorage.upload).toHaveBeenCalledWith(
        expect.objectContaining({
          buffer: file.buffer,
          originalFilename: file.originalFilename,
          mimeType: file.mimeType,
          uploaderId: 'user-1',
        }),
      );
      const createArgs = mockPrisma.documentVersion.create.mock.calls[0][0];
      expect(createArgs.data.versionNumber).toBe(1);
      expect(createArgs.data.storageKey).toBe('k1');
    });

    it('increments versionNumber for a document that already has versions', async () => {
      mockPrisma.document.findUnique.mockResolvedValue({
        id: 'doc-1',
        ownerUserId: 'user-1',
        status: 'DRAFT',
      });
      mockPrisma.documentVersion.count.mockResolvedValue(2);
      mockStorage.upload.mockResolvedValue({
        key: 'k3',
        originalFilename: 'a.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 5,
      });
      mockPrisma.documentVersion.create.mockResolvedValue({
        versionNumber: 3,
        originalFilename: 'a.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 5,
        createdAt: new Date(),
      });

      await service.addVersion('user-1', 'doc-1', file);

      expect(mockPrisma.documentVersion.create.mock.calls[0][0].data.versionNumber).toBe(3);
    });

    it('throws ForbiddenException when the caller does not own the document', async () => {
      mockPrisma.document.findUnique.mockResolvedValue({ id: 'doc-1', ownerUserId: 'someone-else' });

      await expect(service.addVersion('user-1', 'doc-1', file)).rejects.toThrow(
        ForbiddenException,
      );
      expect(mockStorage.upload).not.toHaveBeenCalled();
    });

    it('throws ConflictException when a racing insert violates the (documentId, versionNumber) unique constraint', async () => {
      mockPrisma.document.findUnique.mockResolvedValue({
        id: 'doc-1',
        ownerUserId: 'user-1',
        status: 'DRAFT',
      });
      mockPrisma.documentVersion.count.mockResolvedValue(0);
      mockStorage.upload.mockResolvedValue({
        key: 'k1',
        originalFilename: 'a.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 5,
      });
      mockPrisma.documentVersion.create.mockRejectedValue(uniqueConstraintError());

      await expect(service.addVersion('user-1', 'doc-1', file)).rejects.toThrow(
        ConflictException,
      );
    });

    it('throws ConflictException when the document is no longer DRAFT', async () => {
      mockPrisma.document.findUnique.mockResolvedValue({
        id: 'doc-1',
        ownerUserId: 'user-1',
        status: 'APPROVED',
      });

      await expect(service.addVersion('user-1', 'doc-1', file)).rejects.toThrow(
        ConflictException,
      );
      expect(mockStorage.upload).not.toHaveBeenCalled();
    });
  });

  describe('getDownloadStream', () => {
    it("returns a stream using the latest version's stored key, mimeType, and sizeBytes", async () => {
      mockPrisma.documentVersion.findFirst.mockResolvedValue({
        storageKey: 'k1',
        mimeType: 'application/pdf',
        sizeBytes: 10,
        originalFilename: 'a.pdf',
      });
      const aStream = {} as NodeJS.ReadableStream;
      mockStorage.getDownloadStream.mockResolvedValue({
        stream: aStream,
        mimeType: 'ignored',
        sizeBytes: 999,
      });

      const result = await service.getDownloadStream('doc-1');

      expect(result.stream).toBe(aStream);
      expect(result.mimeType).toBe('application/pdf');
      expect(result.sizeBytes).toBe(10);
      expect(result.originalFilename).toBe('a.pdf');
    });

    it('throws NotFoundException when the document has no uploaded version', async () => {
      mockPrisma.documentVersion.findFirst.mockResolvedValue(null);

      await expect(service.getDownloadStream('doc-1')).rejects.toThrow(NotFoundException);
    });
  });

  describe('decide', () => {
    function mockTransaction(updateCount: number, approval: unknown) {
      mockPrisma.$transaction.mockImplementation(async (callback: (tx: unknown) => unknown) => {
        const tx = {
          document: { updateMany: jest.fn().mockResolvedValue({ count: updateCount }) },
          documentApproval: { create: jest.fn().mockResolvedValue(approval) },
        };
        return callback(tx);
      });
    }

    it('on APPROVED: updates status, creates the approval row, emits document.approved, and writes an audit record', async () => {
      mockPrisma.document.findUnique.mockResolvedValue({
        id: 'doc-1',
        title: 't',
        status: 'DRAFT',
        ownerUserId: 'owner-1',
      });
      mockPrisma.organization.findFirst.mockResolvedValue({ id: 'org-1' });
      const approval = { id: 'approval-1', decision: 'APPROVED', comment: null, createdAt: new Date() };
      mockTransaction(1, approval);

      await service.decide('approver-1', 'doc-1', { decision: 'APPROVED' as never });

      expect(mockEventBus.emit).toHaveBeenCalledTimes(1);
      const emitted = mockEventBus.emit.mock.calls[0][0];
      expect(emitted.eventName).toBe('document.approved');
      expect(emitted.recordId).toBe('doc-1');
      expect(emitted.actorId).toBe('approver-1');
      expect(emitted.payload.ownerUserId).toBe('owner-1');
      expect(emitted.orgId).toBe('org-1');
      expect(emitted.schemaVersion).toBe('1.0');

      expect(mockAuditWriter.write).toHaveBeenCalledWith(
        expect.objectContaining({
          actionType: 'DOCUMENT_APPROVED',
          affectedEntity: 'documents',
          affectedRecordId: 'doc-1',
          result: 'SUCCESS',
        }),
      );
    });

    it('on REJECTED: updates status and writes an audit record but does not emit an event', async () => {
      mockPrisma.document.findUnique.mockResolvedValue({ id: 'doc-1', title: 't', status: 'DRAFT' });
      const approval = { id: 'approval-1', decision: 'REJECTED', comment: null, createdAt: new Date() };
      mockTransaction(1, approval);

      await service.decide('approver-1', 'doc-1', { decision: 'REJECTED' as never });

      expect(mockEventBus.emit).not.toHaveBeenCalled();
      expect(mockAuditWriter.write).toHaveBeenCalledWith(
        expect.objectContaining({ actionType: 'DOCUMENT_REJECTED' }),
      );
    });

    it('throws ConflictException when the document is not in DRAFT status', async () => {
      mockPrisma.document.findUnique.mockResolvedValue({ id: 'doc-1', title: 't', status: 'APPROVED' });
      mockTransaction(0, {});

      await expect(
        service.decide('approver-1', 'doc-1', { decision: 'APPROVED' as never }),
      ).rejects.toThrow(ConflictException);

      expect(mockEventBus.emit).not.toHaveBeenCalled();
      expect(mockAuditWriter.write).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when the document does not exist', async () => {
      mockPrisma.document.findUnique.mockResolvedValue(null);

      await expect(
        service.decide('approver-1', 'doc-1', { decision: 'APPROVED' as never }),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
