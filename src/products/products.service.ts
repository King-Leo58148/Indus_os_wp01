import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  Product,
  ProductFeature,
  ProductModule,
  ProductRoadmap,
  UserStatus,
} from '@prisma/client';
import { randomUUID } from 'crypto';
import { IAuditWriter } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import {
  checkIdempotencyKey,
  lostRace,
  replayStored,
  requestHashOf,
  storeResponse,
} from '../tasks/idempotency';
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

type ProductFeatureWithDependencies = ProductFeature & {
  dependencies: Array<{ dependsOnFeatureId: string }>;
};

type ProductRoadmapWithFeature = ProductRoadmap & {
  feature: Pick<ProductFeature, 'reference' | 'title'>;
};

const toProduct = (product: Product): ProductResponseDto => ({
  id: product.id,
  orgId: product.orgId,
  reference: product.reference,
  name: product.name,
  description: product.description,
  ownerId: product.ownerId,
  division: product.division,
  status: product.status,
  stage: product.stage,
  currentVersion: product.currentVersion,
  createdBy: product.createdBy,
  createdAt: product.createdAt.toISOString(),
  updatedAt: product.updatedAt.toISOString(),
});

const toProductModule = (module: ProductModule): ProductModuleResponseDto => ({
  id: module.id,
  productId: module.productId,
  key: module.key,
  name: module.name,
  description: module.description,
  position: module.position,
  createdBy: module.createdBy,
  createdAt: module.createdAt.toISOString(),
  updatedAt: module.updatedAt.toISOString(),
});

const toProductFeature = (
  feature: ProductFeatureWithDependencies,
): ProductFeatureResponseDto => ({
  id: feature.id,
  productId: feature.productId,
  moduleId: feature.moduleId,
  reference: feature.reference,
  title: feature.title,
  description: feature.description,
  priority: feature.priority,
  status: feature.status,
  dependsOnFeatureIds: feature.dependencies.map(
    (dependency) => dependency.dependsOnFeatureId,
  ),
  createdBy: feature.createdBy,
  createdAt: feature.createdAt.toISOString(),
  updatedAt: feature.updatedAt.toISOString(),
});

const toProductRoadmap = (
  roadmap: ProductRoadmapWithFeature,
): ProductRoadmapResponseDto => ({
  id: roadmap.id,
  productId: roadmap.productId,
  featureId: roadmap.featureId,
  featureReference: roadmap.feature.reference,
  featureTitle: roadmap.feature.title,
  targetRelease: roadmap.targetRelease,
  milestone: roadmap.milestone,
  plannedStartAt: roadmap.plannedStartAt?.toISOString() ?? null,
  plannedEndAt: roadmap.plannedEndAt?.toISOString() ?? null,
  actualStartAt: roadmap.actualStartAt?.toISOString() ?? null,
  actualEndAt: roadmap.actualEndAt?.toISOString() ?? null,
  createdBy: roadmap.createdBy,
  createdAt: roadmap.createdAt.toISOString(),
  updatedAt: roadmap.updatedAt.toISOString(),
});

const encodeCursor = (product: Product): string =>
  Buffer.from(`${product.createdAt.toISOString()}|${product.id}`).toString('base64url');

const decodeCursor = (cursor?: string): { createdAt: Date; id: string } | undefined => {
  if (!cursor) return undefined;
  if (cursor.length > 256) {
    throw new BadRequestException('Invalid product cursor');
  }
  try {
    const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
    const separator = decoded.indexOf('|');
    const date = decoded.slice(0, separator);
    const id = decoded.slice(separator + 1);
    const createdAt = new Date(date);
    if (
      separator < 0 ||
      Number.isNaN(createdAt.getTime()) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        id,
      )
    ) {
      throw new Error('Invalid product cursor');
    }
    return { createdAt, id };
  } catch {
    throw new BadRequestException('Invalid product cursor');
  }
};

@Injectable()
export class ProductsService {
  private readonly logger = new Logger(ProductsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
  ) {}

  async list(
    user: AuthenticatedUser,
    query: ListProductsQueryDto,
  ): Promise<ProductPageDto> {
    this.assertPermission(user, 'product.read');
    const orgId = await this.resolveOrgId();
    const cursor = decodeCursor(query.cursor);
    const divisions = this.scopedDivisions(user);
    const rows = await this.prisma.product.findMany({
      where: {
        orgId,
        deletedAt: null,
        ...(divisions ? { division: { in: divisions, mode: 'insensitive' } } : {}),
        ...(cursor
          ? {
              OR: [
                { createdAt: { gt: cursor.createdAt } },
                { createdAt: cursor.createdAt, id: { gt: cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: query.limit + 1,
    });
    const hasMore = rows.length > query.limit;
    const data = rows.slice(0, query.limit);
    return {
      data: data.map(toProduct),
      nextCursor: hasMore ? encodeCursor(data[data.length - 1]) : null,
    };
  }

  async get(user: AuthenticatedUser, id: string): Promise<ProductResponseDto> {
    this.assertPermission(user, 'product.read');
    const orgId = await this.resolveOrgId();
    const product = await this.prisma.product.findFirst({
      where: { id, orgId, deletedAt: null },
    });
    if (!product || !this.canAccessDivision(user, product.division)) {
      throw new NotFoundException('Product not found');
    }
    return toProduct(product);
  }

  async create(
    user: AuthenticatedUser,
    dto: CreateProductDto,
    { idempotencyKey, sourceIp }: { idempotencyKey?: string; sourceIp?: string } = {},
  ): Promise<ProductResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    this.assertPermission(user, 'product.create');
    this.assertCanAccessDivision(user, dto.division);
    await this.assertActiveOwner(dto.ownerId, dto.division);
    const orgId = await this.resolveOrgId();
    const requestHash = requestHashOf([
      dto.reference,
      dto.name,
      dto.description ?? null,
      dto.ownerId,
      dto.division,
      dto.status,
      dto.stage,
      dto.currentVersion,
    ]);
    const replay = (key: string) =>
      replayStored<ProductResponseDto>(
        this.prisma,
        user.userId,
        'POST /products',
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }

    let product: Product;
    try {
      product = await this.prisma.$transaction(async (tx) => {
        const created = await tx.product.create({
          data: {
            orgId,
            reference: dto.reference,
            name: dto.name,
            description: dto.description ?? null,
            ownerId: dto.ownerId,
            division: dto.division,
            status: dto.status,
            stage: dto.stage,
            currentVersion: dto.currentVersion,
            createdBy: user.userId,
          },
        });
        await tx.activityEvent.create({
          data: {
            orgId,
            entityType: 'product',
            entityId: created.id,
            actorId: user.userId,
            eventType: 'product.created',
            afterJson: toProduct(created) as unknown as Prisma.InputJsonObject,
          },
        });
        if (idempotencyKey) {
          await storeResponse(
            tx,
            user.userId,
            'POST /products',
            idempotencyKey,
            requestHash,
            toProduct(created),
          );
        }
        return created;
      });
    } catch (error) {
      if (idempotencyKey && lostRace(error)) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException({
          error: 'product_reference_taken',
          message: 'Another product already uses this reference',
        });
      }
      throw error;
    }

    const result = toProduct(product);
    await this.audit(
      user,
      'PRODUCT_CREATED',
      'products',
      product.id,
      { ...result },
      sourceIp,
    );
    return result;
  }

  async update(
    user: AuthenticatedUser,
    id: string,
    dto: UpdateProductDto,
    { sourceIp }: { sourceIp?: string } = {},
  ): Promise<ProductResponseDto> {
    this.assertPermission(user, 'product.update');
    if (Object.keys(dto).length === 0) {
      throw new BadRequestException('At least one field must be provided');
    }
    const orgId = await this.resolveOrgId();
    const current = await this.prisma.product.findFirst({
      where: { id, orgId, deletedAt: null },
    });
    if (!current || !this.canAccessDivision(user, current.division)) {
      throw new NotFoundException('Product not found');
    }
    const division = dto.division ?? current.division;
    this.assertCanAccessDivision(user, division);
    await this.assertActiveOwner(dto.ownerId ?? current.ownerId, division);

    let updated: Product;
    try {
      updated = await this.prisma.$transaction(async (tx) => {
        const result = await tx.product.update({
          where: { id },
          data: {
            ...dto,
            description: dto.description === undefined ? undefined : dto.description,
          },
        });
        await tx.activityEvent.create({
          data: {
            orgId,
            entityType: 'product',
            entityId: id,
            actorId: user.userId,
            eventType: 'product.updated',
            beforeJson: toProduct(current) as unknown as Prisma.InputJsonObject,
            afterJson: toProduct(result) as unknown as Prisma.InputJsonObject,
          },
        });
        return result;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException({
          error: 'product_reference_taken',
          message: 'Another product already uses this reference',
        });
      }
      throw error;
    }

    const response = toProduct(updated);
    await this.audit(user, 'PRODUCT_UPDATED', 'products', id, { ...response }, sourceIp, {
      ...toProduct(current),
    });
    return response;
  }

  async listModules(
    user: AuthenticatedUser,
    productId: string,
  ): Promise<ProductModuleListDto> {
    await this.accessibleProduct(user, productId, 'product.read');
    const modules = await this.prisma.productModule.findMany({
      where: { productId, deletedAt: null },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
    });
    return { data: modules.map(toProductModule) };
  }

  async createModule(
    user: AuthenticatedUser,
    productId: string,
    dto: CreateProductModuleDto,
    { sourceIp }: { sourceIp?: string } = {},
  ): Promise<ProductModuleResponseDto> {
    const product = await this.accessibleProduct(user, productId, 'product.update');
    let module: ProductModule;
    try {
      module = await this.prisma.$transaction(async (tx) => {
        let position = dto.position;
        if (position === undefined) {
          const last = await tx.productModule.aggregate({
            where: { productId, deletedAt: null },
            _max: { position: true },
          });
          position = last._max.position === null ? 0 : last._max.position + 1;
        }
        const created = await tx.productModule.create({
          data: {
            productId,
            key: dto.key,
            name: dto.name,
            description: dto.description ?? null,
            position,
            createdBy: user.userId,
          },
        });
        await tx.activityEvent.create({
          data: {
            orgId: product.orgId,
            entityType: 'product_module',
            entityId: created.id,
            actorId: user.userId,
            eventType: 'product.module_created',
            afterJson: toProductModule(created) as unknown as Prisma.InputJsonObject,
          },
        });
        return created;
      });
    } catch (error) {
      this.throwDuplicate(error, 'product_module_key_taken');
    }

    const response = toProductModule(module);
    await this.audit(
      user,
      'PRODUCT_MODULE_CREATED',
      'product_modules',
      module.id,
      { ...response },
      sourceIp,
    );
    return response;
  }

  async listFeatures(
    user: AuthenticatedUser,
    productId: string,
  ): Promise<ProductFeatureListDto> {
    await this.accessibleProduct(user, productId, 'product.read');
    const features = await this.prisma.productFeature.findMany({
      where: { productId, deletedAt: null },
      include: {
        dependencies: {
          select: { dependsOnFeatureId: true },
          orderBy: { dependsOnFeatureId: 'asc' },
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return {
      data: features.map((feature) =>
        toProductFeature(feature as ProductFeatureWithDependencies),
      ),
    };
  }

  async createFeature(
    user: AuthenticatedUser,
    productId: string,
    dto: CreateProductFeatureDto,
    { sourceIp }: { sourceIp?: string } = {},
  ): Promise<ProductFeatureResponseDto> {
    const product = await this.accessibleProduct(user, productId, 'product.update');
    if (dto.moduleId) {
      const module = await this.prisma.productModule.findFirst({
        where: { id: dto.moduleId, productId, deletedAt: null },
        select: { id: true },
      });
      if (!module) throw new BadRequestException('moduleId must belong to this product');
    }
    const dependencyIds = dto.dependsOnFeatureIds ?? [];
    if (dependencyIds.length > 0) {
      const dependencies = await this.prisma.productFeature.findMany({
        where: {
          productId,
          id: { in: dependencyIds },
          deletedAt: null,
        },
        select: { id: true },
      });
      if (dependencies.length !== dependencyIds.length) {
        throw new BadRequestException(
          'dependsOnFeatureIds must refer to existing features in this product',
        );
      }
    }

    let feature: ProductFeatureWithDependencies;
    try {
      feature = await this.prisma.$transaction(async (tx) => {
        const created = await tx.productFeature.create({
          data: {
            productId,
            moduleId: dto.moduleId ?? null,
            reference: dto.reference,
            title: dto.title,
            description: dto.description ?? null,
            priority: dto.priority,
            status: dto.status,
            createdBy: user.userId,
          },
        });
        if (dependencyIds.length > 0) {
          await tx.productFeatureDependency.createMany({
            data: dependencyIds.map((dependsOnFeatureId) => ({
              productId,
              featureId: created.id,
              dependsOnFeatureId,
            })),
          });
        }
        const withDependencies = await tx.productFeature.findUniqueOrThrow({
          where: { id: created.id },
          include: {
            dependencies: {
              select: { dependsOnFeatureId: true },
              orderBy: { dependsOnFeatureId: 'asc' },
            },
          },
        });
        await tx.activityEvent.create({
          data: {
            orgId: product.orgId,
            entityType: 'product_feature',
            entityId: withDependencies.id,
            actorId: user.userId,
            eventType: 'product.feature_created',
            afterJson: toProductFeature(
              withDependencies,
            ) as unknown as Prisma.InputJsonObject,
          },
        });
        return withDependencies;
      });
    } catch (error) {
      this.throwDuplicate(error, 'product_feature_reference_taken');
    }

    const response = toProductFeature(feature);
    await this.audit(
      user,
      'PRODUCT_FEATURE_CREATED',
      'product_features',
      feature.id,
      { ...response },
      sourceIp,
    );
    return response;
  }

  async listRoadmap(
    user: AuthenticatedUser,
    productId: string,
  ): Promise<ProductRoadmapListDto> {
    await this.accessibleProduct(user, productId, 'product.read');
    const items = await this.prisma.productRoadmap.findMany({
      where: { productId, deletedAt: null },
      include: { feature: { select: { reference: true, title: true } } },
      orderBy: [
        { plannedEndAt: { sort: 'asc', nulls: 'last' } },
        { targetRelease: 'asc' },
        { milestone: 'asc' },
        { id: 'asc' },
      ],
    });
    return {
      data: items.map((item) => toProductRoadmap(item as ProductRoadmapWithFeature)),
    };
  }

  async createRoadmapItem(
    user: AuthenticatedUser,
    productId: string,
    dto: CreateProductRoadmapDto,
    { sourceIp }: { sourceIp?: string } = {},
  ): Promise<ProductRoadmapResponseDto> {
    const product = await this.accessibleProduct(user, productId, 'product.update');
    const feature = await this.prisma.productFeature.findFirst({
      where: { id: dto.featureId, productId, deletedAt: null },
      select: { id: true },
    });
    if (!feature) {
      throw new BadRequestException(
        'featureId must refer to an active feature in this product',
      );
    }
    const plannedStartAt = dto.plannedStartAt ? new Date(dto.plannedStartAt) : null;
    const plannedEndAt = dto.plannedEndAt ? new Date(dto.plannedEndAt) : null;
    if (
      plannedStartAt &&
      plannedEndAt &&
      plannedStartAt.getTime() > plannedEndAt.getTime()
    ) {
      throw new BadRequestException('plannedStartAt must be before plannedEndAt');
    }

    let item: ProductRoadmapWithFeature;
    try {
      item = await this.prisma.$transaction(async (tx) => {
        const created = await tx.productRoadmap.create({
          data: {
            productId,
            featureId: dto.featureId,
            targetRelease: dto.targetRelease,
            milestone: dto.milestone,
            plannedStartAt,
            plannedEndAt,
            createdBy: user.userId,
          },
          include: { feature: { select: { reference: true, title: true } } },
        });
        await tx.activityEvent.create({
          data: {
            orgId: product.orgId,
            entityType: 'product_roadmap',
            entityId: created.id,
            actorId: user.userId,
            eventType: 'product.roadmap_item_created',
            afterJson: toProductRoadmap(created) as unknown as Prisma.InputJsonObject,
          },
        });
        return created;
      });
    } catch (error) {
      this.throwDuplicate(error, 'product_feature_already_on_roadmap');
    }

    const response = toProductRoadmap(item);
    await this.audit(
      user,
      'PRODUCT_ROADMAP_ITEM_CREATED',
      'product_roadmaps',
      item.id,
      { ...response },
      sourceIp,
    );
    return response;
  }

  private async accessibleProduct(
    user: AuthenticatedUser,
    productId: string,
    permission: 'product.read' | 'product.update',
  ): Promise<Product> {
    this.assertPermission(user, permission);
    const orgId = await this.resolveOrgId();
    const product = await this.prisma.product.findFirst({
      where: { id: productId, orgId, deletedAt: null },
    });
    if (!product || !this.canAccessDivision(user, product.division)) {
      throw new NotFoundException('Product not found');
    }
    return product;
  }

  async requireProductAccess(
    user: AuthenticatedUser,
    productId: string,
    permission: 'product.read' | 'product.update',
  ): Promise<Product> {
    return this.accessibleProduct(user, productId, permission);
  }

  private throwDuplicate(error: unknown, code: string): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ConflictException({
        error: code,
        message: 'A record with the same product reference already exists',
      });
    }
    throw error;
  }

  private scopedDivisions(user: AuthenticatedUser): string[] | undefined {
    if (user.scopeDivisions.includes(null)) return undefined;
    return user.scopeDivisions.filter(
      (division): division is string => division !== null,
    );
  }

  private canAccessDivision(user: AuthenticatedUser, division: string): boolean {
    if (user.scopeDivisions.includes(null)) return true;
    return user.scopeDivisions.some(
      (scope) => scope !== null && scope.toLowerCase() === division.toLowerCase(),
    );
  }

  private assertCanAccessDivision(user: AuthenticatedUser, division: string): void {
    if (!this.canAccessDivision(user, division)) {
      throw new ForbiddenException('Cross-scope access is denied');
    }
  }

  private assertPermission(user: AuthenticatedUser, permission: string): void {
    if (!user.permissions.includes(permission)) {
      throw new ForbiddenException('Insufficient permissions');
    }
  }

  private async assertActiveOwner(ownerId: string, division: string): Promise<void> {
    const owner = await this.prisma.user.findFirst({
      where: { id: ownerId, deletedAt: null },
      select: {
        id: true,
        status: true,
        userRoles: { select: { scopeDivision: true } },
      },
    });
    if (!owner || owner.status !== UserStatus.ACTIVE) {
      throw new BadRequestException('ownerId must be an active user');
    }
    if (
      !owner.userRoles.some(
        ({ scopeDivision }) =>
          scopeDivision === null ||
          scopeDivision.toLowerCase() === division.toLowerCase(),
      )
    ) {
      throw new BadRequestException('ownerId must be in the product division');
    }
  }

  private async resolveOrgId(): Promise<string> {
    const organization = await this.prisma.organization.findFirst({
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    if (!organization) {
      throw new InternalServerErrorException(
        'No organization configured: run prisma/seed-tasks.ts first',
      );
    }
    return organization.id;
  }

  private async audit(
    user: AuthenticatedUser,
    actionType: string,
    affectedEntity: string,
    productId: string,
    newValue: Record<string, unknown>,
    sourceIp?: string,
    previousValue: Record<string, unknown> | null = null,
  ): Promise<void> {
    try {
      await this.auditWriter.write({
        actorId: user.userId,
        actionType,
        affectedEntity,
        affectedRecordId: productId,
        previousValue: previousValue ? { ...previousValue } : null,
        newValue: { ...newValue },
        sourceIp,
        sessionId: user.sessionId,
        result: 'SUCCESS',
        correlationId: randomUUID(),
      });
    } catch (error) {
      this.logger.error(
        `Audit write failed (${actionType} ${productId})`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
