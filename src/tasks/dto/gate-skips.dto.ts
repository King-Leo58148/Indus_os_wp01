import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export const GATES = ['QA', 'REVIEW', 'APPROVAL'] as const;
export type Gate = (typeof GATES)[number];

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class SkipGateDto {
  @ApiProperty({ enum: GATES })
  @IsIn(GATES)
  gate: Gate;

  @ApiProperty({
    maxLength: 1000,
    description:
      'Why the gate is skipped. Required: a missing or blank reason gives 422.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

export class GateSkipResponseDto {
  @ApiProperty({ description: 'The id of the activity event that records the skip.' })
  id: string;
  @ApiProperty({ format: 'uuid' }) taskId: string;
  @ApiProperty({ enum: GATES }) gate: Gate;
  @ApiProperty() reason: string;
  @ApiProperty({ format: 'uuid' }) skippedBy: string;
  @ApiProperty({ format: 'date-time' }) skippedAt: string;
}
