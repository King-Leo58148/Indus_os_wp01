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

  @Get('employees')
  @RequirePermissions('report.workload.read')
  @ApiOperation({ summary: 'Employee workload (same raw task counts as /workload)' })
  getEmployees() {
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

  @Get('projects')
  @RequirePermissions('report.project_health.read')
  @ApiOperation({ summary: 'Project report (same raw health counts as /project-health)' })
  getProjects() {
    return this.reportingService.getProjectHealth();
  }

  @Get('divisions')
  @RequirePermissions('report.project_health.read')
  @ApiOperation({ summary: 'Product portfolio counts by division' })
  getDivisions() {
    return this.reportingService.getDivisionSummary();
  }

  @Get('qa')
  @RequirePermissions('report.qa_pass_rate.read')
  @ApiOperation({ summary: 'QA pass/fail/block and defect counts' })
  getQa() {
    return this.reportingService.getQaSummary();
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
