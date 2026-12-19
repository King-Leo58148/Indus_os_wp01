import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsOptional } from 'class-validator';
import { ReportExportFormat, ReportExportStatus, ReportExportType } from '@prisma/client';

export class CreateReportExportDto {
  @ApiProperty({ enum: ReportExportType })
  @IsEnum(ReportExportType)
  reportType: ReportExportType;

  @ApiProperty({ enum: ReportExportFormat })
  @IsEnum(ReportExportFormat)
  format: ReportExportFormat;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  to?: string;
}

export class ReportExportResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ enum: ReportExportType }) reportType: ReportExportType;
  @ApiProperty({ enum: ReportExportFormat }) format: ReportExportFormat;
  @ApiProperty({ enum: ReportExportStatus }) status: ReportExportStatus;
  @ApiProperty({ type: Object }) filters: Record<string, unknown>;
  @ApiProperty({ type: String, nullable: true }) storageKey: string | null;
  @ApiProperty({ type: String, nullable: true }) errorMessage: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  completedAt: string | null;
}
