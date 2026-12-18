import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { ApprovalDecision, DocumentStatus, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { IAuditWriter, IEventBus, IStorageService } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateDocumentDto,
  DecideApprovalDto,
  ListDocumentsQueryDto,
  UpdateDocumentDto,
} from './dto/documents.dto';

export interface DocumentVersionSummary {
  versionNumber: number;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: Date;
}

export interface DocumentView {
  id: string;
  title: string;
  description: string | null;
  ownerUserId: string;
  status: DocumentStatus;
  createdAt: Date;
  updatedAt: Date;
  latestVersion: DocumentVersionSummary | null;
}

interface DocumentWithVersions {
  id: string;
  title: string;
  description: string | null;
  ownerUserId: string;
  status: DocumentStatus;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class DocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONTRACTS_TOKENS.STORAGE_SERVICE)
    private readonly storage: IStorageService,
    @Inject(CONTRACTS_TOKENS.EVENT_BUS)
    private readonly eventBus: IEventBus,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
  ) {}

  private toView(
    document: DocumentWithVersions,
    versions: DocumentVersionSummary[],
  ): DocumentView {
    const latest = versions[0];
    return {
      id: document.id,
      title: document.title,
      description: document.description,
      ownerUserId: document.ownerUserId,
      status: document.status,
      createdAt: document.createdAt,
      updatedAt: document.updatedAt,
      latestVersion: latest
        ? {
            versionNumber: latest.versionNumber,
            originalFilename: latest.originalFilename,
            mimeType: latest.mimeType,
            sizeBytes: latest.sizeBytes,
            createdAt: latest.createdAt,
          }
        : null,
    };
  }

  async create(ownerUserId: string, dto: CreateDocumentDto): Promise<DocumentView> {
    const document = await this.prisma.document.create({
      data: {
        ownerUserId,
        title: dto.title,
        description: dto.description,
      },
    });
    return this.toView(document, []);
  }

  async findAll(
    query: ListDocumentsQueryDto,
  ): Promise<{ items: DocumentView[]; total: number; page: number; pageSize: number }> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const where: Prisma.DocumentWhereInput = {
      ...(query.status ? { status: query.status } : {}),
    };

    const [documents, total] = await Promise.all([
      this.prisma.document.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { versions: { orderBy: { versionNumber: 'desc' }, take: 1 } },
      }),
      this.prisma.document.count({ where }),
    ]);

    return {
      items: documents.map((document) =>
        this.toView(document, document.versions),
      ),
      total,
      page,
      pageSize,
    };
  }

  async findById(id: string): Promise<DocumentView> {
    const document = await this.prisma.document.findUnique({
      where: { id },
      include: { versions: { orderBy: { versionNumber: 'desc' }, take: 1 } },
    });
    if (!document) {
      throw new NotFoundException('Document not found');
    }
    return this.toView(document, document.versions);
  }

  async update(
    userId: string,
    id: string,
    dto: UpdateDocumentDto,
  ): Promise<DocumentView> {
    const document = await this.prisma.document.findUnique({
      where: { id },
      include: { versions: { orderBy: { versionNumber: 'desc' }, take: 1 } },
    });
    if (!document) {
      throw new NotFoundException('Document not found');
    }
    if (document.ownerUserId !== userId) {
      throw new ForbiddenException('Only the document owner may edit it');
    }
    if (document.status !== DocumentStatus.DRAFT) {
      throw new ConflictException('Document is no longer editable');
    }

    const updated = await this.prisma.document.update({
      where: { id },
      data: { title: dto.title, description: dto.description },
    });
    return this.toView(updated, document.versions);
  }

  async addVersion(
    userId: string,
    documentId: string,
    file: { buffer: Buffer; originalFilename: string; mimeType: string },
  ): Promise<DocumentVersionSummary> {
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
    });
    if (!document) {
      throw new NotFoundException('Document not found');
    }
    if (document.ownerUserId !== userId) {
      throw new ForbiddenException('Only the document owner may add a version');
    }
    if (document.status !== DocumentStatus.DRAFT) {
      throw new ConflictException('Document is no longer editable');
    }

    const nextVersionNumber =
      (await this.prisma.documentVersion.count({ where: { documentId } })) + 1;

    const stored = await this.storage.upload({
      buffer: file.buffer,
      originalFilename: file.originalFilename,
      mimeType: file.mimeType,
      uploaderId: userId,
    });

    try {
      return await this.prisma.documentVersion.create({
        data: {
          documentId,
          versionNumber: nextVersionNumber,
          storageKey: stored.key,
          originalFilename: file.originalFilename,
          mimeType: file.mimeType,
          sizeBytes: stored.sizeBytes,
          uploadedByUserId: userId,
        },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException('Concurrent upload detected — retry');
      }
      throw err;
    }
  }

  async getDownloadStream(documentId: string): Promise<{
    stream: NodeJS.ReadableStream;
    mimeType: string;
    sizeBytes: number;
    originalFilename: string;
  }> {
    const version = await this.prisma.documentVersion.findFirst({
      where: { documentId },
      orderBy: { versionNumber: 'desc' },
    });
    if (!version) {
      throw new NotFoundException('No uploaded file for this document');
    }

    const { stream } = await this.storage.getDownloadStream(version.storageKey);
    return {
      stream,
      mimeType: version.mimeType,
      sizeBytes: version.sizeBytes,
      originalFilename: version.originalFilename,
    };
  }

  async decide(
    approverUserId: string,
    documentId: string,
    dto: DecideApprovalDto,
  ) {
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
    });
    if (!document) {
      throw new NotFoundException('Document not found');
    }

    const correlationId = randomUUID();
    const approval = await this.prisma.$transaction(async (tx) => {
      const updateResult = await tx.document.updateMany({
        where: { id: documentId, status: DocumentStatus.DRAFT },
        data: { status: dto.decision },
      });
      if (updateResult.count === 0) {
        throw new ConflictException('Document has already been decided');
      }
      return tx.documentApproval.create({
        data: {
          documentId,
          approverUserId,
          decision: dto.decision,
          comment: dto.comment ?? null,
          correlationId,
        },
      });
    });

    if (dto.decision === ApprovalDecision.APPROVED) {
      await this.eventBus.emit({
        eventName: 'document.approved',
        recordId: documentId,
        actorId: approverUserId,
        timestamp: new Date().toISOString(),
        correlationId,
        idempotencyKey: approval.id,
        orgId: await this.resolveOrgId(),
        schemaVersion: '1.0',
        payload: { documentId, title: document.title, ownerUserId: document.ownerUserId },
      });
    }

    await this.auditWriter.write({
      actorId: approverUserId,
      actionType:
        dto.decision === ApprovalDecision.APPROVED
          ? 'DOCUMENT_APPROVED'
          : 'DOCUMENT_REJECTED',
      affectedEntity: 'documents',
      affectedRecordId: documentId,
      newValue: { status: dto.decision, comment: dto.comment ?? null },
      result: 'SUCCESS',
      correlationId,
    });

    return approval;
  }

  // Single-org deployment today — revisit if/when multi-org is needed.
  private async resolveOrgId(): Promise<string> {
    const organization = await this.prisma.organization.findFirst({
      orderBy: { createdAt: 'asc' },
    });
    if (!organization) {
      throw new InternalServerErrorException(
        'No organization configured — run prisma/seed-tasks.ts before using this endpoint',
      );
    }
    return organization.id;
  }
}
