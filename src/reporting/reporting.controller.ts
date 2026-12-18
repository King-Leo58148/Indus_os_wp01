import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermissions } from '../rbac/decorators';
import { ReportingService } from './reporting.service';

@ApiTags('Reporting')
@ApiBearerAuth()
@Controller('reports')
export class ReportingController {
  constructor(private readonly reportingService: ReportingService) {}

  @Get('workload')
  @RequirePermissions('report.workload.read')
  @ApiOperation({
    summary:
      'Task counts per assignee by status category (raw counts, not a capacity score)',
  })
  getWorkload() {
    return this.reportingService.getWorkload();
  }

  @Get('project-health')
  @RequirePermissions('report.project_health.read')
  @ApiOperation({
    summary:
      'Task counts per project: active/done/overdue (raw counts, not a health score)',
  })
  getProjectHealth() {
    return this.reportingService.getProjectHealth();
  }

  @Get('approval-bottlenecks')
  @RequirePermissions('report.approval_bottlenecks.read')
  @ApiOperation({
    summary:
      'Approval counts per project by outcome, plus pending-and-overdue (raw counts, not a bottleneck score)',
  })
  getApprovalBottlenecks() {
    return this.reportingService.getApprovalBottlenecks();
  }
}
