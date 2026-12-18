import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class GateRuleInputDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  taskTypeId: string;

  @ApiProperty() @IsBoolean() requiresQa: boolean;
  @ApiProperty() @IsBoolean() requiresReview: boolean;
  @ApiProperty() @IsBoolean() requiresApproval: boolean;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'The one person who approves this type. Not with approverRole.',
  })
  @IsOptional()
  @IsUUID()
  approverUserId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'An organisation role whose holders approve this type, such as MANAGER. Not with approverUserId. With neither, the approver must hold MANAGER.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  approverRole?: string | null;
}

export class ReplaceGateRulesDto {
  @ApiProperty({
    type: [GateRuleInputDto],
    description:
      'Every gate rule of the project. Types left out go back to the defaults: QA for Feature, Bug and Release; review and approval for all.',
  })
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => GateRuleInputDto)
  rules: GateRuleInputDto[];
}

export class GateRuleResponseDto {
  @ApiProperty({ format: 'uuid' }) taskTypeId: string;
  @ApiProperty() taskTypeCode: string;
  @ApiProperty() taskTypeName: string;
  @ApiProperty() requiresQa: boolean;
  @ApiProperty() requiresReview: boolean;
  @ApiProperty() requiresApproval: boolean;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) approverUserId:
    string | null;
  @ApiProperty({ type: String, nullable: true }) approverRole: string | null;
  @ApiProperty({ description: 'False when the type uses the defaults.' })
  configured: boolean;
}

export class GateRulesResponseDto {
  @ApiProperty({
    type: [GateRuleResponseDto],
    description: "The effective rule for each of the organisation's task types.",
  })
  data: GateRuleResponseDto[];
}
