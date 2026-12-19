import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { DeploymentStatus, ReleaseStatus } from '@prisma/client';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class CreateReleaseDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() productId: string;
  @ApiProperty({ maxLength: 100 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  version: string;
  @ApiProperty({ maxLength: 10000 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(10000)
  notes: string;
}

export class AddReleaseTaskDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() taskId: string;
}

export class AddReleaseDefectDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() defectId: string;
}

export class AddReleaseEvidenceDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() testResultId: string;
  @ApiProperty({ maxLength: 1000 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  evidenceKey: string;
}

export class AddReleaseApprovalDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() qualityApprovalId: string;
}

export class CreateDeploymentDto {
  @ApiProperty({ maxLength: 200 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  environment: string;
  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  deployedAt?: string;
}

export class CreateDeploymentRollbackDto {
  @ApiProperty({ maxLength: 5000 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  reason: string;
}

export class ReleaseResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) productId: string;
  @ApiProperty() version: string;
  @ApiProperty() notes: string;
  @ApiProperty({ enum: ReleaseStatus }) status: ReleaseStatus;
  @ApiProperty({ format: 'uuid' }) createdBy: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ format: 'date-time' }) updatedAt: string;
}

export class ReleaseListDto {
  @ApiProperty({ type: [ReleaseResponseDto] })
  data: ReleaseResponseDto[];
}

export class ReleaseTaskResponseDto {
  @ApiProperty({ format: 'uuid' }) releaseId: string;
  @ApiProperty({ format: 'uuid' }) taskId: string;
  @ApiProperty({ format: 'uuid' }) createdBy: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
}

export class ReleaseDefectResponseDto {
  @ApiProperty({ format: 'uuid' }) releaseId: string;
  @ApiProperty({ format: 'uuid' }) defectId: string;
  @ApiProperty({ format: 'uuid' }) createdBy: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
}

export class ReleaseEvidenceResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) releaseId: string;
  @ApiProperty({ format: 'uuid' }) testResultId: string;
  @ApiProperty() evidenceKey: string;
  @ApiProperty({ format: 'uuid' }) createdBy: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
}

export class ReleaseApprovalResponseDto {
  @ApiProperty({ format: 'uuid' }) releaseId: string;
  @ApiProperty({ format: 'uuid' }) qualityApprovalId: string;
  @ApiProperty({ format: 'uuid' }) createdBy: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
}

export class DeploymentResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) releaseId: string;
  @ApiProperty() environment: string;
  @ApiProperty({ enum: DeploymentStatus }) status: DeploymentStatus;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  deployedAt: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  deployedBy: string | null;
  @ApiProperty({ format: 'uuid' }) createdBy: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ format: 'date-time' }) updatedAt: string;
}

export class DeploymentRollbackResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) deploymentId: string;
  @ApiProperty() reason: string;
  @ApiProperty({ format: 'date-time' }) rolledBackAt: string;
  @ApiProperty({ format: 'uuid' }) rolledBackBy: string;
  @ApiProperty({ format: 'uuid' }) createdBy: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
}

export class ListReleasesQueryDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() productId: string;
}
