import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Request } from 'express';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import {
  CreateRepositoryDto,
  CreateSpecificationDto,
  CreateSpecificationVersionDto,
  ListRepositoriesQueryDto,
  ListSpecificationsQueryDto,
  ProductRepositoryListDto,
  ProductRepositoryResponseDto,
  ProductSpecificationListDto,
  ProductSpecificationResponseDto,
} from './dto/engineering.dto';
import { EngineeringService } from './engineering.service';

type RequestWithUser = Request & { user: AuthenticatedUser };

@ApiTags('Engineering')
@ApiBearerAuth()
@Controller('engineering')
export class EngineeringController {
  constructor(private readonly engineering: EngineeringService) {}

  @Get('specifications')
  @ApiOkResponse({ type: ProductSpecificationListDto })
  @ApiForbiddenResponse({ description: 'Insufficient permission' })
  listSpecifications(
    @Req() req: RequestWithUser,
    @Query() query: ListSpecificationsQueryDto,
  ): Promise<ProductSpecificationListDto> {
    return this.engineering.listSpecifications(req.user, query);
  }

  @Post('specifications')
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to replay its result.',
  })
  @ApiCreatedResponse({ type: ProductSpecificationResponseDto })
  @ApiBadRequestResponse({
    description: 'Invalid specification input or Idempotency-Key',
  })
  @ApiConflictResponse({ description: 'Reference/version already exists' })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  createSpecification(
    @Req() req: RequestWithUser,
    @Body() dto: CreateSpecificationDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<ProductSpecificationResponseDto> {
    return this.engineering.createSpecification(req.user, dto, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }

  @Post('specifications/:id/versions')
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to replay its result.',
  })
  @ApiCreatedResponse({ type: ProductSpecificationResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid specification version' })
  @ApiConflictResponse({ description: 'Reference/version already exists' })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  @ApiNotFoundResponse({ description: 'Specification not found' })
  createSpecificationVersion(
    @Req() req: RequestWithUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateSpecificationVersionDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<ProductSpecificationResponseDto> {
    return this.engineering.createSpecificationVersion(req.user, id, dto, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }

  @Get('repositories')
  @ApiOkResponse({ type: ProductRepositoryListDto })
  @ApiForbiddenResponse({ description: 'Insufficient permission' })
  listRepositories(
    @Req() req: RequestWithUser,
    @Query() query: ListRepositoriesQueryDto,
  ): Promise<ProductRepositoryListDto> {
    return this.engineering.listRepositories(req.user, query);
  }

  @Post('repositories')
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to replay its result.',
  })
  @ApiCreatedResponse({ type: ProductRepositoryResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid GitHub repository URL' })
  @ApiConflictResponse({ description: 'Repository URL already registered' })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  createRepository(
    @Req() req: RequestWithUser,
    @Body() dto: CreateRepositoryDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<ProductRepositoryResponseDto> {
    return this.engineering.createRepository(req.user, dto, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }
}
