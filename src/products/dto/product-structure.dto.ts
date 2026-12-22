import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class CreateProductModuleDto {
  @ApiProperty({ maxLength: 50 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(50)
  key: string;

  @ApiProperty({ maxLength: 200 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name: string;

  @ApiPropertyOptional({ maxLength: 5000 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(5000)
  description?: string;

  @ApiPropertyOptional({ minimum: 0, maximum: 100000, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100000)
  position?: number;
}

export class ProductModuleResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) productId: string;
  @ApiProperty() key: string;
  @ApiProperty() name: string;
  @ApiProperty({ type: String, nullable: true }) description: string | null;
  @ApiProperty() position: number;
  @ApiProperty({ format: 'uuid' }) createdBy: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ format: 'date-time' }) updatedAt: string;
}

export class ProductModuleListDto {
  @ApiProperty({ type: [ProductModuleResponseDto] })
  data: ProductModuleResponseDto[];
}

export class CreateProductFeatureDto {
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

  @ApiPropertyOptional({ maxLength: 5000 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(5000)
  description?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  moduleId?: string;

  @ApiProperty({ maxLength: 50, description: 'Value pending an approved catalog.' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(50)
  priority: string;

  @ApiProperty({ maxLength: 50, description: 'Value pending an approved catalog.' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(50)
  status: string;

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description: 'Existing feature IDs that must be completed first.',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsUUID('all', { each: true })
  dependsOnFeatureIds?: string[];
}

export class ProductFeatureResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) productId: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  moduleId: string | null;
  @ApiProperty() reference: string;
  @ApiProperty() title: string;
  @ApiProperty({ type: String, nullable: true }) description: string | null;
  @ApiProperty() priority: string;
  @ApiProperty() status: string;
  @ApiProperty({ type: [String], format: 'uuid' })
  dependsOnFeatureIds: string[];
  @ApiProperty({ format: 'uuid' }) createdBy: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ format: 'date-time' }) updatedAt: string;
}

export class ProductFeatureListDto {
  @ApiProperty({ type: [ProductFeatureResponseDto] })
  data: ProductFeatureResponseDto[];
}

export class CreateProductRoadmapDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  featureId: string;

  @ApiProperty({ maxLength: 100 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  targetRelease: string;

  @ApiProperty({ maxLength: 200 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  milestone: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  plannedStartAt?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  plannedEndAt?: string;
}

export class ProductRoadmapResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) productId: string;
  @ApiProperty({ format: 'uuid' }) featureId: string;
  @ApiProperty() featureReference: string;
  @ApiProperty() featureTitle: string;
  @ApiProperty() targetRelease: string;
  @ApiProperty() milestone: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  plannedStartAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  plannedEndAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  actualStartAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  actualEndAt: string | null;
  @ApiProperty({ format: 'uuid' }) createdBy: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ format: 'date-time' }) updatedAt: string;
}

export class ProductRoadmapListDto {
  @ApiProperty({ type: [ProductRoadmapResponseDto] })
  data: ProductRoadmapResponseDto[];
}
