import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBadRequestResponse,
  ApiCreatedResponse,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Request } from 'express';
import { RequirePermissions } from '../rbac/decorators';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import {
  CreateProductDto,
  ListProductsQueryDto,
  ProductPageDto,
  ProductResponseDto,
  UpdateProductDto,
} from './dto/products.dto';
import {
  CreateProductFeatureDto,
  CreateProductModuleDto,
  CreateProductRoadmapDto,
  ProductFeatureListDto,
  ProductFeatureResponseDto,
  ProductModuleListDto,
  ProductModuleResponseDto,
  ProductRoadmapListDto,
  ProductRoadmapResponseDto,
} from './dto/product-structure.dto';
import { ProductsService } from './products.service';

type RequestWithUser = Request & { user: AuthenticatedUser };

@ApiTags('Products')
@ApiBearerAuth()
@Controller('products')
export class ProductsController {
  constructor(private readonly products: ProductsService) {}

  @Get()
  @RequirePermissions('product.read')
  @ApiOkResponse({ type: ProductPageDto })
  @ApiForbiddenResponse({ description: 'Insufficient permission' })
  list(
    @Req() req: RequestWithUser,
    @Query() query: ListProductsQueryDto,
  ): Promise<ProductPageDto> {
    return this.products.list(req.user, query);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions('product.create')
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Repeat the same request with the same key to replay its result.',
  })
  @ApiBadRequestResponse({ description: 'Invalid input or Idempotency-Key' })
  @ApiConflictResponse({
    description: 'Reference already used or key reused with other details',
  })
  @ApiCreatedResponse({ type: ProductResponseDto })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  create(
    @Req() req: RequestWithUser,
    @Body() dto: CreateProductDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<ProductResponseDto> {
    return this.products.create(req.user, dto, {
      idempotencyKey,
      sourceIp: req.ip,
    });
  }

  @Get(':id')
  @RequirePermissions('product.read')
  @ApiOkResponse({ type: ProductResponseDto })
  @ApiNotFoundResponse({ description: 'Product not found' })
  get(
    @Req() req: RequestWithUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ProductResponseDto> {
    return this.products.get(req.user, id);
  }

  @Patch(':id')
  @RequirePermissions('product.update')
  @ApiOkResponse({ type: ProductResponseDto })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  @ApiNotFoundResponse({ description: 'Product not found' })
  update(
    @Req() req: RequestWithUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProductDto,
  ): Promise<ProductResponseDto> {
    return this.products.update(req.user, id, dto, { sourceIp: req.ip });
  }

  @Get(':id/modules')
  @ApiOkResponse({ type: ProductModuleListDto })
  @ApiForbiddenResponse({ description: 'Insufficient permission' })
  @ApiNotFoundResponse({ description: 'Product not found' })
  listModules(
    @Req() req: RequestWithUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ProductModuleListDto> {
    return this.products.listModules(req.user, id);
  }

  @Post(':id/modules')
  @HttpCode(HttpStatus.CREATED)
  @ApiCreatedResponse({ type: ProductModuleResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid input' })
  @ApiConflictResponse({ description: 'Module key already exists' })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  @ApiNotFoundResponse({ description: 'Product not found' })
  createModule(
    @Req() req: RequestWithUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateProductModuleDto,
  ): Promise<ProductModuleResponseDto> {
    return this.products.createModule(req.user, id, dto, { sourceIp: req.ip });
  }

  @Get(':id/features')
  @ApiOkResponse({ type: ProductFeatureListDto })
  @ApiForbiddenResponse({ description: 'Insufficient permission' })
  @ApiNotFoundResponse({ description: 'Product not found' })
  listFeatures(
    @Req() req: RequestWithUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ProductFeatureListDto> {
    return this.products.listFeatures(req.user, id);
  }

  @Post(':id/features')
  @HttpCode(HttpStatus.CREATED)
  @ApiCreatedResponse({ type: ProductFeatureResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid module or dependency reference' })
  @ApiConflictResponse({ description: 'Feature reference already exists' })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  @ApiNotFoundResponse({ description: 'Product not found' })
  createFeature(
    @Req() req: RequestWithUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateProductFeatureDto,
  ): Promise<ProductFeatureResponseDto> {
    return this.products.createFeature(req.user, id, dto, { sourceIp: req.ip });
  }

  @Get(':id/roadmap')
  @ApiOkResponse({ type: ProductRoadmapListDto })
  @ApiForbiddenResponse({ description: 'Insufficient permission' })
  @ApiNotFoundResponse({ description: 'Product not found' })
  listRoadmap(
    @Req() req: RequestWithUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ProductRoadmapListDto> {
    return this.products.listRoadmap(req.user, id);
  }

  @Post(':id/roadmap')
  @HttpCode(HttpStatus.CREATED)
  @ApiCreatedResponse({ type: ProductRoadmapResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid feature reference or schedule' })
  @ApiConflictResponse({ description: 'Feature already exists on the roadmap' })
  @ApiForbiddenResponse({ description: 'Insufficient permission or scope' })
  @ApiNotFoundResponse({ description: 'Product not found' })
  createRoadmapItem(
    @Req() req: RequestWithUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateProductRoadmapDto,
  ): Promise<ProductRoadmapResponseDto> {
    return this.products.createRoadmapItem(req.user, id, dto, {
      sourceIp: req.ip,
    });
  }
}
