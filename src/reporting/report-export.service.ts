import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  ReportExport,
  ReportExportFormat,
  ReportExportStatus,
  ReportExportType,
} from '@prisma/client';
import { randomUUID } from 'crypto';
import * as PDFDocument from 'pdfkit';
import { IAuditWriter, IStorageService } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import {
  checkIdempotencyKey,
  lostRace,
  replayStored,
  requestHashOf,
  storeResponse,
} from '../tasks/idempotency';
import { CreateReportExportDto, ReportExportResponseDto } from './dto/report-export.dto';
import { ReportingService } from './reporting.service';

const toExport = (record: ReportExport): ReportExportResponseDto => ({
  id: record.id,
  reportType: record.reportType,
  format: record.format,
  status: record.status,
  filters: record.filtersJson as Record<string, unknown>,
  storageKey: record.storageKey,
  errorMessage: record.errorMessage,
  createdAt: record.createdAt.toISOString(),
  completedAt: record.completedAt?.toISOString() ?? null,
});

@Injectable()
export class ReportExportService {
  private readonly logger = new Logger(ReportExportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly reporting: ReportingService,
    @Inject(CONTRACTS_TOKENS.STORAGE_SERVICE)
    private readonly storage: IStorageService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
  ) {}

  async create(
    user: AuthenticatedUser,
    dto: CreateReportExportDto,
    { idempotencyKey, sourceIp }: { idempotencyKey?: string; sourceIp?: string } = {},
  ): Promise<ReportExportResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    this.assertPermission(user);
    this.assertGlobalScope(user);
    const from = dto.from ? new Date(dto.from) : undefined;
    const to = dto.to ? new Date(dto.to) : undefined;
    this.assertDateRange(from, to);
    const filters = {
      ...(from ? { from: from.toISOString() } : {}),
      ...(to ? { to: to.toISOString() } : {}),
    };
    const requestHash = requestHashOf([
      dto.reportType,
      dto.format,
      filters.from ?? null,
      filters.to ?? null,
    ]);
    const replay = (key: string) =>
      replayStored<ReportExportResponseDto>(
        this.prisma,
        user.userId,
        'POST /reports/exports',
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }

    let record: ReportExport;
    try {
      record = await this.prisma.$transaction(async (tx) => {
        const created = await tx.reportExport.create({
          data: {
            requestedBy: user.userId,
            reportType: dto.reportType,
            format: dto.format,
            status: ReportExportStatus.PENDING,
            filtersJson: filters as Prisma.InputJsonObject,
          },
        });
        if (idempotencyKey) {
          await storeResponse(
            tx,
            user.userId,
            'POST /reports/exports',
            idempotencyKey,
            requestHash,
            toExport(created),
          );
        }
        return created;
      });
    } catch (error) {
      if (idempotencyKey && lostRace(error)) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }
      throw error;
    }

    const result = await this.run(record, user);
    if (idempotencyKey) {
      await this.prisma.idempotencyKey.update({
        where: {
          userId_endpoint_key: {
            userId: user.userId,
            endpoint: 'POST /reports/exports',
            key: idempotencyKey,
          },
        },
        data: { responseBody: result as unknown as Prisma.InputJsonObject },
      });
    }
    await this.audit(
      user,
      result.status === ReportExportStatus.COMPLETED
        ? 'REPORT_EXPORT_COMPLETED'
        : 'REPORT_EXPORT_FAILED',
      result,
      sourceIp,
    );
    return result;
  }

  async get(user: AuthenticatedUser, id: string): Promise<ReportExportResponseDto> {
    this.assertPermission(user);
    const record = await this.prisma.reportExport.findFirst({
      where: { id, requestedBy: user.userId },
    });
    if (!record) throw new NotFoundException('Report export not found');
    return toExport(record);
  }

  async retry(
    user: AuthenticatedUser,
    id: string,
    { sourceIp }: { sourceIp?: string } = {},
  ): Promise<ReportExportResponseDto> {
    this.assertPermission(user);
    this.assertGlobalScope(user);
    const record = await this.prisma.reportExport.findFirst({
      where: { id, requestedBy: user.userId, status: ReportExportStatus.FAILED },
    });
    if (!record) {
      throw new NotFoundException('Failed report export not found');
    }
    const result = await this.run(record, user);
    await this.audit(
      user,
      result.status === ReportExportStatus.COMPLETED
        ? 'REPORT_EXPORT_RETRIED'
        : 'REPORT_EXPORT_RETRY_FAILED',
      result,
      sourceIp,
    );
    return result;
  }

  private async run(
    record: ReportExport,
    user: AuthenticatedUser,
  ): Promise<ReportExportResponseDto> {
    try {
      const filters = record.filtersJson as Record<string, unknown>;
      const from = typeof filters.from === 'string' ? new Date(filters.from) : undefined;
      const to = typeof filters.to === 'string' ? new Date(filters.to) : undefined;
      const data = await this.getData(record.reportType, from, to);
      const buffer =
        record.format === ReportExportFormat.CSV
          ? this.csvBuffer(data)
          : await this.pdfBuffer(record.reportType, data);
      const stored = await this.storage.upload({
        buffer,
        originalFilename: `report-${record.id}.${record.format.toLowerCase()}`,
        mimeType:
          record.format === ReportExportFormat.CSV ? 'text/csv' : 'application/pdf',
        uploaderId: user.userId,
      });
      const completed = await this.prisma.reportExport.update({
        where: { id: record.id },
        data: {
          status: ReportExportStatus.COMPLETED,
          storageKey: stored.key,
          errorMessage: null,
          completedAt: new Date(),
        },
      });
      return toExport(completed);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Report export generation failed';
      this.logger.error(
        `Report export ${record.id} failed: ${message}`,
        error instanceof Error ? error.stack : undefined,
      );
      const failed = await this.prisma.reportExport.update({
        where: { id: record.id },
        data: {
          status: ReportExportStatus.FAILED,
          storageKey: null,
          errorMessage: message,
          completedAt: new Date(),
        },
      });
      return toExport(failed);
    }
  }

  private async getData(
    reportType: ReportExportType,
    from?: Date,
    to?: Date,
  ): Promise<unknown> {
    switch (reportType) {
      case ReportExportType.PROJECTS:
        return this.reporting.getProjectHealth(from, to);
      case ReportExportType.EMPLOYEES:
        return this.reporting.getWorkload(from, to);
      case ReportExportType.DIVISIONS:
        return this.reporting.getDivisionSummary(from, to);
      case ReportExportType.QA:
        return this.reporting.getQaSummary(from, to);
    }
  }

  private csvBuffer(data: unknown): Buffer {
    const rows = this.rows(data);
    const headers = Array.from(new Set(rows.flatMap((row) => Object.keys(row))));
    const lines = [
      headers.map(this.csvCell).join(','),
      ...rows.map((row) => headers.map((header) => this.csvCell(row[header])).join(',')),
    ];
    return Buffer.from(lines.join('\r\n'), 'utf8');
  }

  private csvCell(value: unknown): string {
    const text =
      value === null || value === undefined
        ? ''
        : typeof value === 'object'
          ? JSON.stringify(value)
          : String(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  private async pdfBuffer(reportType: ReportExportType, data: unknown): Promise<Buffer> {
    const rows = this.rows(data);
    const chunks: Buffer[] = [];
    const document = new PDFDocument({ margin: 50 });
    return new Promise<Buffer>((resolve, reject) => {
      document.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
      document.on('end', () => resolve(Buffer.concat(chunks)));
      document.on('error', reject);
      document.fontSize(16).text(`${reportType} report`, { underline: true });
      document.moveDown();
      for (const row of rows) {
        document.fontSize(10).text(JSON.stringify(row));
        document.moveDown(0.25);
      }
      document.end();
    });
  }

  private rows(data: unknown): Record<string, unknown>[] {
    if (!Array.isArray(data)) {
      return [
        typeof data === 'object' && data !== null
          ? (data as Record<string, unknown>)
          : { value: data },
      ];
    }
    return data.map((item) =>
      typeof item === 'object' && item !== null
        ? (item as Record<string, unknown>)
        : { value: item },
    );
  }

  private assertPermission(user: AuthenticatedUser): void {
    if (!user.permissions.includes('report.export')) {
      throw new ForbiddenException('Insufficient permissions');
    }
  }

  private assertGlobalScope(user: AuthenticatedUser): void {
    if (!user.scopeDivisions.includes(null)) {
      throw new ForbiddenException(
        'Report exports require global scope until scoped formulas are approved',
      );
    }
  }

  private assertDateRange(from?: Date, to?: Date): void {
    if (from && to && from.getTime() > to.getTime()) {
      throw new BadRequestException('from must be before to');
    }
  }

  private async audit(
    user: AuthenticatedUser,
    actionType: string,
    record: ReportExportResponseDto,
    sourceIp?: string,
  ): Promise<void> {
    try {
      await this.auditWriter.write({
        actorId: user.userId,
        actionType,
        affectedEntity: 'report_exports',
        affectedRecordId: record.id,
        newValue: { ...record },
        sourceIp,
        sessionId: user.sessionId,
        result: 'SUCCESS',
        correlationId: randomUUID(),
      });
    } catch (error) {
      this.logger.error(
        `Audit write failed (${actionType} ${record.id})`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
