import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { NotificationCategory } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';

export class ListNotificationsQueryDto {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number = 20;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  unreadOnly?: boolean;
}

export class NotificationPreferencesDto {
  @ApiProperty({ enum: NotificationCategory, isArray: true })
  @IsArray()
  @IsEnum(NotificationCategory, { each: true })
  mutedCategories: NotificationCategory[];

  @ApiPropertyOptional({
    enum: NotificationCategory,
    isArray: true,
    description: 'Categories still shown in-app but not emailed.',
  })
  @IsOptional()
  @IsArray()
  @IsEnum(NotificationCategory, { each: true })
  emailOptOutCategories?: NotificationCategory[];
}
