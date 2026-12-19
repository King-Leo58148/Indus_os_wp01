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
import { Prisma, Product, UserStatus } from '@prisma/client';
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
    await this.audit(user, 'PRODUCT_CREATED', product.id, result, sourceIp);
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
    await this.audit(user, 'PRODUCT_UPDATED', id, response, sourceIp, toProduct(current));
    return response;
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
    productId: string,
    newValue: ProductResponseDto,
    sourceIp?: string,
    previousValue: ProductResponseDto | null = null,
  ): Promise<void> {
    try {
      await this.auditWriter.write({
        actorId: user.userId,
        actionType,
        affectedEntity: 'products',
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
