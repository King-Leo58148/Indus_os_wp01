import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';

export class GithubIntegrationStatusDto {
  @ApiProperty() provider: string;
  @ApiProperty() status: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastSyncedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) lastError: string | null;
}

export class GithubRepositoryQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  productId: string;
}

export class GithubPullRequestQueryDto extends GithubRepositoryQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  repositoryId?: string;
}

export class GithubBranchQueryDto extends GithubRepositoryQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  repositoryId?: string;
}

export class GithubRepositoryDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) productId: string;
  @ApiProperty() repositoryUrl: string;
  @ApiProperty() repositoryOwner: string;
  @ApiProperty() repositoryName: string;
  @ApiProperty() defaultBranch: string;
  @ApiProperty() integrationStatus: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastSyncedAt: string | null;
}

export class GithubRepositoryListDto {
  @ApiProperty({ type: [GithubRepositoryDto] })
  data: GithubRepositoryDto[];
}

export class GithubPullRequestDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) repositoryId: string;
  @ApiProperty() externalId: string;
  @ApiProperty() number: number;
  @ApiProperty() title: string;
  @ApiProperty() state: string;
  @ApiProperty() headSha: string;
  @ApiProperty() baseBranch: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  taskId: string | null;
  @ApiProperty({ format: 'date-time' }) updatedAt: string;
}

export class GithubPullRequestListDto {
  @ApiProperty({ type: [GithubPullRequestDto] })
  data: GithubPullRequestDto[];
}

export class GithubBranchDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) repositoryId: string;
  @ApiProperty() name: string;
  @ApiProperty() headSha: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  taskId: string | null;
  @ApiProperty({ format: 'date-time' }) updatedAt: string;
}

export class GithubBranchListDto {
  @ApiProperty({ type: [GithubBranchDto] })
  data: GithubBranchDto[];
}
