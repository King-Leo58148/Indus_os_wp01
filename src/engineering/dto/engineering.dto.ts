import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class CreateSpecificationDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  productId: string;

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

  @ApiProperty({ type: [String], maxItems: 100 })
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(5000, { each: true })
  functionalRequirements: string[];

  @ApiProperty({ type: [String], maxItems: 100 })
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(5000, { each: true })
  nonFunctionalRequirements: string[];

  @ApiPropertyOptional({ maxLength: 10000 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(10000)
  architectureNotes?: string;

  @ApiProperty({ type: [String], maxItems: 100 })
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(5000, { each: true })
  apiRequirements: string[];

  @ApiProperty({ type: [String], maxItems: 100 })
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(5000, { each: true })
  dataRequirements: string[];

  @ApiProperty({ type: [String], maxItems: 100 })
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(5000, { each: true })
  securityRequirements: string[];

  @ApiProperty({ type: [String], maxItems: 100 })
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(5000, { each: true })
  acceptanceCriteria: string[];
}

export class CreateSpecificationVersionDto extends PartialType(
  OmitType(CreateSpecificationDto, ['productId', 'reference'] as const),
) {}

export class ListSpecificationsQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  productId: string;
}

export class ProductSpecificationResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) productId: string;
  @ApiProperty() reference: string;
  @ApiProperty() title: string;
  @ApiProperty() objective: string;
  @ApiProperty({ type: [String] }) functionalRequirements: string[];
  @ApiProperty({ type: [String] }) nonFunctionalRequirements: string[];
  @ApiProperty({ type: String, nullable: true }) architectureNotes: string | null;
  @ApiProperty({ type: [String] }) apiRequirements: string[];
  @ApiProperty({ type: [String] }) dataRequirements: string[];
  @ApiProperty({ type: [String] }) securityRequirements: string[];
  @ApiProperty({ type: [String] }) acceptanceCriteria: string[];
  @ApiProperty({ minimum: 1 }) version: number;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  previousVersionId: string | null;
  @ApiProperty({ default: 'DRAFT' }) reviewState: string;
  @ApiProperty({ format: 'uuid' }) createdBy: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ format: 'date-time' }) updatedAt: string;
}

export class ProductSpecificationListDto {
  @ApiProperty({ type: [ProductSpecificationResponseDto] })
  data: ProductSpecificationResponseDto[];
}

export class CreateRepositoryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  productId: string;

  @ApiProperty({
    example: 'https://github.com/indus-dynamics/indus-chain',
    description:
      'Public GitHub repository reference; credentials are never accepted here.',
  })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  repositoryUrl: string;

  @ApiProperty({ maxLength: 200, example: 'main' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  defaultBranch: string;
}

export class ListRepositoriesQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  productId: string;
}

export class ProductRepositoryResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) productId: string;
  @ApiProperty() repositoryUrl: string;
  @ApiProperty() repositoryOwner: string;
  @ApiProperty() repositoryName: string;
  @ApiProperty() defaultBranch: string;
  @ApiProperty() integrationStatus: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastSyncedAt: string | null;
  @ApiProperty({ format: 'uuid' }) createdBy: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ format: 'date-time' }) updatedAt: string;
}

export class ProductRepositoryListDto {
  @ApiProperty({ type: [ProductRepositoryResponseDto] })
  data: ProductRepositoryResponseDto[];
}
