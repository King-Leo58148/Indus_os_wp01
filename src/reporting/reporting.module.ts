import { Module } from '@nestjs/common';
import { ReportingController } from './reporting.controller';
import { ReportExportController } from './report-export.controller';
import { ReportExportService } from './report-export.service';
import { ReportingService } from './reporting.service';

@Module({
  controllers: [ReportingController, ReportExportController],
  providers: [ReportingService, ReportExportService],
})
export class ReportingModule {}
