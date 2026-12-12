import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DocumentStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateDocumentDto,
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
  constructor(private readonly prisma: PrismaService) {}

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

    const updated = await this.prisma.document.update({
      where: { id },
      data: { title: dto.title, description: dto.description },
    });
    return this.toView(updated, document.versions);
  }
}
