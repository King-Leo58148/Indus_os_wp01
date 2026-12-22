import { ForbiddenException } from '@nestjs/common';
import { ReportExportFormat, ReportExportStatus, ReportExportType } from '@prisma/client';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { ReportExportService } from './report-export.service';

const now = new Date('2026-12-19T10:00:00Z');
const record = {
  id: 'd9605406-3292-4591-b896-76d9c8785453',
  requestedBy: 'user-1',
  reportType: ReportExportType.PROJECTS,
  format: ReportExportFormat.CSV,
  status: ReportExportStatus.PENDING,
  filtersJson: {},
  storageKey: null,
  errorMessage: null,
  createdAt: now,
  completedAt: null,
};
const user = {
  userId: 'user-1',
  sessionId: 'session-1',
  permissions: ['report.export'],
  scopeDivisions: [null],
} as AuthenticatedUser;

function setup() {
  const tx = {
    reportExport: {
      create: jest.fn().mockImplementation(async ({ data }) => ({
        ...record,
        ...data,
      })),
    },
    idempotencyKey: { create: jest.fn() },
  };
  const prisma = {
    reportExport: {
      create: jest.fn(),
      findFirst: jest.fn().mockResolvedValue(record),
      update: jest.fn().mockImplementation(async ({ data }) => ({
        ...record,
        ...data,
        completedAt: data.completedAt ?? now,
      })),
    },
    idempotencyKey: {
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn(),
    },
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
  };
  const reporting = {
    getProjectHealth: jest.fn().mockResolvedValue([
      {
        projectId: 'project-1',
        projectName: 'Project One',
        status: 'ACTIVE',
        totalTasks: 2,
        activeTasks: 1,
        doneTasks: 1,
        overdueTasks: 0,
      },
    ]),
    getWorkload: jest.fn(),
    getDivisionSummary: jest.fn(),
    getQaSummary: jest.fn(),
  };
  const storage = {
    upload: jest.fn().mockResolvedValue({
      key: 'reports/export.csv',
      originalFilename: 'report.csv',
      mimeType: 'text/csv',
      sizeBytes: 100,
    }),
    getDownloadStream: jest.fn(),
    delete: jest.fn(),
    healthCheck: jest.fn(),
  };
  const audit = { write: jest.fn() };
  const service = new ReportExportService(
    prisma as never,
    reporting as never,
    storage,
    audit,
  );
  return { service, prisma, tx, reporting, storage, audit };
}

describe('ReportExportService', () => {
  it('creates a CSV export, uploads it and marks it complete', async () => {
    const { service, tx, reporting, storage, audit } = setup();

    const result = await service.create(
      user,
      {
        reportType: ReportExportType.PROJECTS,
        format: ReportExportFormat.CSV,
      },
      { idempotencyKey: 'export-1' },
    );

    expect(tx.reportExport.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        requestedBy: user.userId,
        reportType: ReportExportType.PROJECTS,
        format: ReportExportFormat.CSV,
        status: ReportExportStatus.PENDING,
      }),
    });
    expect(reporting.getProjectHealth).toHaveBeenCalledWith(undefined, undefined);
    expect(storage.upload).toHaveBeenCalledWith(
      expect.objectContaining({
        mimeType: 'text/csv',
        uploaderId: user.userId,
        buffer: expect.any(Buffer),
      }),
    );
    expect(result).toMatchObject({
      status: ReportExportStatus.COMPLETED,
      storageKey: 'reports/export.csv',
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'REPORT_EXPORT_COMPLETED' }),
    );
  });

  it('creates a PDF export and returns a non-empty PDF buffer', async () => {
    const { service, storage } = setup();

    await service.create(user, {
      reportType: ReportExportType.PROJECTS,
      format: ReportExportFormat.PDF,
    });

    const upload = storage.upload.mock.calls[0][0];
    expect(upload.mimeType).toBe('application/pdf');
    expect(upload.buffer.subarray(0, 4).toString('ascii')).toBe('%PDF');
  });

  it('records failed export generation and supports retry', async () => {
    const { service, prisma, storage, audit } = setup();
    storage.upload.mockRejectedValueOnce(new Error('storage down'));
    prisma.reportExport.update
      .mockResolvedValueOnce({
        ...record,
        status: ReportExportStatus.FAILED,
        errorMessage: 'storage down',
        completedAt: now,
      })
      .mockResolvedValueOnce({
        ...record,
        status: ReportExportStatus.COMPLETED,
        storageKey: 'reports/export.csv',
        completedAt: now,
      });

    const failed = await service.create(user, {
      reportType: ReportExportType.PROJECTS,
      format: ReportExportFormat.CSV,
    });
    expect(failed.status).toBe(ReportExportStatus.FAILED);
    expect(failed.errorMessage).toBe('storage down');

    const retried = await service.retry(user, record.id);
    expect(retried.status).toBe(ReportExportStatus.COMPLETED);
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'REPORT_EXPORT_RETRIED' }),
    );
  });

  it('refuses exports for restricted-scope users', async () => {
    const { service } = setup();

    await expect(
      service.create(
        { ...user, scopeDivisions: ['Engineering'] },
        {
          reportType: ReportExportType.PROJECTS,
          format: ReportExportFormat.CSV,
        },
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('does not disclose another requested export', async () => {
    const { service, prisma } = setup();
    prisma.reportExport.findFirst.mockResolvedValue(null);

    await expect(service.get(user, record.id)).rejects.toThrow('Report export not found');
  });
});
