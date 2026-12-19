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
}
