import { ApiProperty } from '@nestjs/swagger';

export class DashboardHomeDto {
  @ApiProperty() assignedTasks: number;
  @ApiProperty() overdueTasks: number;
  @ApiProperty() projects: number;
  @ApiProperty() pendingApprovals: number;
  @ApiProperty() qaPassed: number;
  @ApiProperty() qaFailed: number;
  @ApiProperty() qaBlocked: number;
  @ApiProperty() readyReleases: number;
}

export class DashboardExecutiveDto {
  @ApiProperty() projects: number;
  @ApiProperty() tasks: number;
  @ApiProperty() products: number;
  @ApiProperty() qaPassed: number;
  @ApiProperty() qaFailed: number;
  @ApiProperty() qaBlocked: number;
  @ApiProperty() readyReleases: number;
}
