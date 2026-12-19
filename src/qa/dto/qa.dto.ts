import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsEnum,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  QaApprovalDecision,
  QaDefectPriority,
  QaDefectSeverity,
  QaDefectStatus,
  QaPlanStatus,
  QaRecommendation,
  QaRetestOutcome,
  QaResultStatus,
  QaRunStatus,
} from '@prisma/client';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class CreateQaTestPlanDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() productId: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() projectId: string;
  @ApiProperty({ maxLength: 100 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  reference: string;
  @ApiProperty({ maxLength: 200 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title: string;
  @ApiProperty({ maxLength: 5000 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  scope: string;
  @ApiProperty({ maxLength: 5000 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  objectives: string;
  @ApiProperty({ maxLength: 500 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  environment: string;
  @ApiPropertyOptional({ maxLength: 5000 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(5000)
  entryCriteria?: string;
  @ApiPropertyOptional({ maxLength: 5000 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(5000)
  exitCriteria?: string;
  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  scheduledStart?: string;
  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  scheduledEnd?: string;
  @ApiPropertyOptional({ enum: QaPlanStatus, default: QaPlanStatus.DRAFT })
  @IsOptional()
  @IsEnum(QaPlanStatus)
  status?: QaPlanStatus;
}

export class QaTestPlanResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) productId: string;
  @ApiProperty({ format: 'uuid' }) projectId: string;
  @ApiProperty() reference: string;
  @ApiProperty() title: string;
  @ApiProperty() scope: string;
  @ApiProperty() objectives: string;
  @ApiProperty() environment: string;
  @ApiProperty({ type: String, nullable: true }) entryCriteria: string | null;
  @ApiProperty({ type: String, nullable: true }) exitCriteria: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  scheduledStart: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  scheduledEnd: string | null;
  @ApiProperty({ enum: QaPlanStatus }) status: QaPlanStatus;
  @ApiProperty({ format: 'uuid' }) createdBy: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ format: 'date-time' }) updatedAt: string;
}

export class QaTestPlanListDto {
  @ApiProperty({ type: [QaTestPlanResponseDto] })
  data: QaTestPlanResponseDto[];
}

export class QaTestStepDto {
  @ApiProperty({ minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  step: number;
  @ApiProperty({ maxLength: 5000 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  action: string;
  @ApiPropertyOptional({ maxLength: 5000 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(5000)
  expectedResult?: string;
}

export class CreateQaTestCaseDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() planId: string;
  @ApiProperty({ maxLength: 100 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  reference: string;
  @ApiProperty({ maxLength: 200 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title: string;
  @ApiProperty({ maxLength: 5000 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  objective: string;
  @ApiPropertyOptional({ maxLength: 5000 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(5000)
  preconditions?: string;
  @ApiProperty({ type: [QaTestStepDto] })
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => QaTestStepDto)
  steps: QaTestStepDto[];
  @ApiProperty({ maxLength: 5000 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  expectedResult: string;
}

export class QaTestCaseResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) planId: string;
  @ApiProperty() reference: string;
  @ApiProperty() title: string;
  @ApiProperty() objective: string;
  @ApiProperty({ type: String, nullable: true }) preconditions: string | null;
  @ApiProperty({ type: [QaTestStepDto] }) steps: QaTestStepDto[];
  @ApiProperty() expectedResult: string;
  @ApiProperty({ format: 'uuid' }) createdBy: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ format: 'date-time' }) updatedAt: string;
}

export class QaTestCaseListDto {
  @ApiProperty({ type: [QaTestCaseResponseDto] })
  data: QaTestCaseResponseDto[];
}

export class CreateQaTestRunDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() planId: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() taskId: string;
  @ApiProperty({ maxLength: 200 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title: string;
  @ApiProperty({ maxLength: 500 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  environment: string;
  @ApiPropertyOptional({ enum: QaRunStatus, default: QaRunStatus.PLANNED })
  @IsOptional()
  @IsEnum(QaRunStatus)
  status?: QaRunStatus;
  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  startedAt?: string;
  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  completedAt?: string;
}

export class QaTestRunResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) planId: string;
  @ApiProperty({ format: 'uuid' }) taskId: string;
  @ApiProperty() title: string;
  @ApiProperty() environment: string;
  @ApiProperty({ enum: QaRunStatus }) status: QaRunStatus;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  startedAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  completedAt: string | null;
  @ApiProperty({ format: 'uuid' }) createdBy: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ format: 'date-time' }) updatedAt: string;
}

export class QaTestRunListDto {
  @ApiProperty({ type: [QaTestRunResponseDto] })
  data: QaTestRunResponseDto[];
}

export class QaEvidenceDto {
  @ApiProperty({ maxLength: 1000 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  storageKey: string;
  @ApiProperty({ maxLength: 500 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  originalName: string;
  @ApiProperty({ maxLength: 200 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  mimeType: string;
  @ApiProperty({ minimum: 0, maximum: 52428800 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(52428800)
  sizeBytes: number;
}

export class CreateQaTestResultDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() caseId: string;
  @ApiProperty({ enum: QaResultStatus }) @IsEnum(QaResultStatus) status: QaResultStatus;
  @ApiProperty({ maxLength: 10000 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(10000)
  actualResult: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() testerId: string;
  @ApiPropertyOptional({ type: [QaEvidenceDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => QaEvidenceDto)
  evidence?: QaEvidenceDto[];
}

export class QaTestEvidenceResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) resultId: string;
  @ApiProperty() storageKey: string;
  @ApiProperty() originalName: string;
  @ApiProperty() mimeType: string;
  @ApiProperty() sizeBytes: number;
  @ApiProperty({ format: 'uuid' }) createdBy: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
}

export class QaTestResultResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) runId: string;
  @ApiProperty({ format: 'uuid' }) caseId: string;
  @ApiProperty({ enum: QaResultStatus }) status: QaResultStatus;
  @ApiProperty() actualResult: string;
  @ApiProperty({ format: 'uuid' }) testerId: string;
  @ApiProperty({ format: 'date-time' }) completedAt: string;
  @ApiProperty({ type: [QaTestEvidenceResponseDto] })
  evidence: QaTestEvidenceResponseDto[];
  @ApiProperty({ format: 'uuid' }) createdBy: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
}

export class CreateQaDefectDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() productId: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() projectId: string;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  taskId?: string;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  testResultId?: string;
  @ApiProperty({ maxLength: 100 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  reference: string;
  @ApiProperty({ maxLength: 200 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title: string;
  @ApiProperty({ maxLength: 10000 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(10000)
  description: string;
  @ApiPropertyOptional({ maxLength: 10000 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(10000)
  reproduction?: string;
  @ApiPropertyOptional({ maxLength: 10000 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(10000)
  expectedActual?: string;
  @ApiProperty({ enum: QaDefectSeverity })
  @IsEnum(QaDefectSeverity)
  severity: QaDefectSeverity;
  @ApiProperty({ enum: QaDefectPriority })
  @IsEnum(QaDefectPriority)
  priority: QaDefectPriority;
  @ApiPropertyOptional({ enum: QaDefectStatus, default: QaDefectStatus.OPEN })
  @IsOptional()
  @IsEnum(QaDefectStatus)
  status?: QaDefectStatus;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  assigneeId?: string;
  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  fixVersion?: string;
}

export class QaDefectResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) productId: string;
  @ApiProperty({ format: 'uuid' }) projectId: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  taskId: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  testResultId: string | null;
  @ApiProperty() reference: string;
  @ApiProperty() title: string;
  @ApiProperty() description: string;
  @ApiProperty({ type: String, nullable: true }) reproduction: string | null;
  @ApiProperty({ type: String, nullable: true }) expectedActual: string | null;
  @ApiProperty({ enum: QaDefectSeverity }) severity: QaDefectSeverity;
  @ApiProperty({ enum: QaDefectPriority }) priority: QaDefectPriority;
  @ApiProperty({ enum: QaDefectStatus }) status: QaDefectStatus;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  assigneeId: string | null;
  @ApiProperty({ type: String, nullable: true }) fixVersion: string | null;
  @ApiProperty({ format: 'uuid' }) createdBy: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ format: 'date-time' }) updatedAt: string;
}

export class CreateQaDefectRetestDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  testResultId?: string;
  @ApiProperty({ enum: QaRetestOutcome })
  @IsEnum(QaRetestOutcome)
  outcome: QaRetestOutcome;
  @ApiPropertyOptional({ maxLength: 5000 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(5000)
  notes?: string;
  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  evidenceRefs?: string[];
}

export class QaDefectRetestResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) defectId: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  testResultId: string | null;
  @ApiProperty({ enum: QaRetestOutcome }) outcome: QaRetestOutcome;
  @ApiProperty({ type: String, nullable: true }) notes: string | null;
  @ApiProperty({ type: [String] }) evidenceRefs: string[];
  @ApiProperty({ format: 'uuid' }) retestedBy: string;
  @ApiProperty({ format: 'date-time' }) retestedAt: string;
  @ApiProperty({ format: 'uuid' }) createdBy: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
}

export class CreateQaQualityApprovalDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() productId: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() taskId: string;
  @ApiProperty({ enum: QaRecommendation })
  @IsEnum(QaRecommendation)
  recommendation: QaRecommendation;
  @ApiProperty({ enum: QaApprovalDecision })
  @IsEnum(QaApprovalDecision)
  decision: QaApprovalDecision;
  @ApiProperty({ type: Object })
  @IsObject()
  evidenceJson: Record<string, unknown>;
}

export class QaQualityApprovalResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) productId: string;
  @ApiProperty({ format: 'uuid' }) taskId: string;
  @ApiProperty({ enum: QaRecommendation }) recommendation: QaRecommendation;
  @ApiProperty({ enum: QaApprovalDecision }) decision: QaApprovalDecision;
  @ApiProperty({ type: Object }) evidenceJson: Record<string, unknown>;
  @ApiProperty({ format: 'uuid' }) createdBy: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
}

export class ListQaPlansQueryDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() productId: string;
}

export class ListQaCasesQueryDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() planId: string;
}

export class ListQaRunsQueryDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() planId: string;
}
