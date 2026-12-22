import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, ProductRepository, ProductSpecification } from '@prisma/client';
import { randomUUID } from 'crypto';
import { IAuditWriter } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { ProductsService } from '../products/products.service';
import {
  checkIdempotencyKey,
  lostRace,
  replayStored,
  requestHashOf,
  storeResponse,
} from '../tasks/idempotency';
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

type SpecificationFields = Pick<
  ProductSpecification,
  | 'title'
  | 'objective'
  | 'functionalRequirements'
  | 'nonFunctionalRequirements'
  | 'architectureNotes'
  | 'apiRequirements'
  | 'dataRequirements'
  | 'securityRequirements'
  | 'acceptanceCriteria'
>;

const toSpecification = (
  specification: ProductSpecification,
): ProductSpecificationResponseDto => ({
  id: specification.id,
  productId: specification.productId,
  reference: specification.reference,
  title: specification.title,
  objective: specification.objective,
  functionalRequirements: specification.functionalRequirements,
  nonFunctionalRequirements: specification.nonFunctionalRequirements,
  architectureNotes: specification.architectureNotes,
  apiRequirements: specification.apiRequirements,
  dataRequirements: specification.dataRequirements,
  securityRequirements: specification.securityRequirements,
  acceptanceCriteria: specification.acceptanceCriteria,
  version: specification.version,
  previousVersionId: specification.previousVersionId,
  reviewState: specification.reviewState,
  createdBy: specification.createdBy,
  createdAt: specification.createdAt.toISOString(),
  updatedAt: specification.updatedAt.toISOString(),
});

const toRepository = (repository: ProductRepository): ProductRepositoryResponseDto => ({
  id: repository.id,
  productId: repository.productId,
  repositoryUrl: repository.repositoryUrl,
  repositoryOwner: repository.repositoryOwner,
  repositoryName: repository.repositoryName,
  defaultBranch: repository.defaultBranch,
  integrationStatus: repository.integrationStatus,
  lastSyncedAt: repository.lastSyncedAt?.toISOString() ?? null,
  createdBy: repository.createdBy,
  createdAt: repository.createdAt.toISOString(),
  updatedAt: repository.updatedAt.toISOString(),
});

const parseGitHubRepository = (
  value: string,
): { repositoryUrl: string; repositoryOwner: string; repositoryName: string } => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BadRequestException('repositoryUrl must be a valid GitHub URL');
  }
  if (
    url.protocol !== 'https:' ||
    url.hostname.toLowerCase() !== 'github.com' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new BadRequestException(
      'repositoryUrl must be a public https://github.com owner/repository URL',
    );
  }
  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length !== 2) {
    throw new BadRequestException(
      'repositoryUrl must contain exactly one owner and repository',
    );
  }
  const owner = segments[0];
  let name = segments[1];
  if (name.toLowerCase().endsWith('.git')) {
    name = name.slice(0, -4);
  }
  if (
    !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(owner) ||
    !/^[A-Za-z0-9_.-]+$/.test(name)
  ) {
    throw new BadRequestException(
      'repositoryUrl contains an invalid GitHub owner or name',
    );
  }
  return {
    repositoryUrl: `https://github.com/${owner}/${name}`,
    repositoryOwner: owner,
    repositoryName: name,
  };
};

@Injectable()
export class EngineeringService {
  private readonly logger = new Logger(EngineeringService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly products: ProductsService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
  ) {}

  async listSpecifications(
    user: AuthenticatedUser,
    query: ListSpecificationsQueryDto,
  ): Promise<ProductSpecificationListDto> {
    await this.products.requireProductAccess(user, query.productId, 'product.read');
    const specifications = await this.prisma.productSpecification.findMany({
      where: { productId: query.productId, deletedAt: null },
      orderBy: [{ reference: 'asc' }, { version: 'desc' }],
    });
    return { data: specifications.map(toSpecification) };
  }

  async createSpecification(
    user: AuthenticatedUser,
    dto: CreateSpecificationDto,
    { idempotencyKey, sourceIp }: { idempotencyKey?: string; sourceIp?: string } = {},
  ): Promise<ProductSpecificationResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    const product = await this.products.requireProductAccess(
      user,
      dto.productId,
      'product.update',
    );
    const requestHash = requestHashOf([
      dto.productId,
      dto.reference,
      dto.title,
      dto.objective,
      dto.functionalRequirements,
      dto.nonFunctionalRequirements,
      dto.architectureNotes ?? null,
      dto.apiRequirements,
      dto.dataRequirements,
      dto.securityRequirements,
      dto.acceptanceCriteria,
    ]);
    const replay = (key: string) =>
      replayStored<ProductSpecificationResponseDto>(
        this.prisma,
        user.userId,
        'POST /engineering/specifications',
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }
    let specification: ProductSpecification;
    try {
      specification = await this.prisma.$transaction(async (tx) => {
        const created = await tx.productSpecification.create({
          data: {
            productId: dto.productId,
            reference: dto.reference,
            title: dto.title,
            objective: dto.objective,
            functionalRequirements: dto.functionalRequirements,
            nonFunctionalRequirements: dto.nonFunctionalRequirements,
            architectureNotes: dto.architectureNotes ?? null,
            apiRequirements: dto.apiRequirements,
            dataRequirements: dto.dataRequirements,
            securityRequirements: dto.securityRequirements,
            acceptanceCriteria: dto.acceptanceCriteria,
            version: 1,
            previousVersionId: null,
            reviewState: 'DRAFT',
            createdBy: user.userId,
          },
        });
        await tx.activityEvent.create({
          data: {
            orgId: product.orgId,
            entityType: 'product_specification',
            entityId: created.id,
            actorId: user.userId,
            eventType: 'product.specification_created',
            afterJson: toSpecification(created) as unknown as Prisma.InputJsonObject,
          },
        });
        if (idempotencyKey) {
          await storeResponse(
            tx,
            user.userId,
            'POST /engineering/specifications',
            idempotencyKey,
            requestHash,
            toSpecification(created),
          );
        }
        return created;
      });
    } catch (error) {
      if (idempotencyKey && lostRace(error)) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }
      this.throwDuplicate(error, 'specification_reference_version_taken');
    }

    const response = toSpecification(specification);
    await this.audit(
      user,
      'PRODUCT_SPECIFICATION_CREATED',
      'product_specifications',
      specification.id,
      { ...response },
      sourceIp,
    );
    return response;
  }

  async createSpecificationVersion(
    user: AuthenticatedUser,
    specificationId: string,
    dto: CreateSpecificationVersionDto,
    { idempotencyKey, sourceIp }: { idempotencyKey?: string; sourceIp?: string } = {},
  ): Promise<ProductSpecificationResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    if (Object.keys(dto).length === 0) {
      throw new BadRequestException('At least one specification field must be provided');
    }
    const previous = await this.prisma.productSpecification.findFirst({
      where: { id: specificationId, deletedAt: null },
    });
    if (!previous) throw new NotFoundException('Specification not found');
    const product = await this.products.requireProductAccess(
      user,
      previous.productId,
      'product.update',
    );
    const requestHash = requestHashOf([
      specificationId,
      dto.title ?? null,
      dto.objective ?? null,
      dto.functionalRequirements ?? null,
      dto.nonFunctionalRequirements ?? null,
      dto.architectureNotes === undefined ? null : dto.architectureNotes,
      dto.apiRequirements ?? null,
      dto.dataRequirements ?? null,
      dto.securityRequirements ?? null,
      dto.acceptanceCriteria ?? null,
    ]);
    const replay = (key: string) =>
      replayStored<ProductSpecificationResponseDto>(
        this.prisma,
        user.userId,
        'POST /engineering/specifications/{id}/versions',
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }
    const fields: SpecificationFields = {
      title: dto.title ?? previous.title,
      objective: dto.objective ?? previous.objective,
      functionalRequirements:
        dto.functionalRequirements ?? previous.functionalRequirements,
      nonFunctionalRequirements:
        dto.nonFunctionalRequirements ?? previous.nonFunctionalRequirements,
      architectureNotes:
        dto.architectureNotes === undefined
          ? previous.architectureNotes
          : dto.architectureNotes,
      apiRequirements: dto.apiRequirements ?? previous.apiRequirements,
      dataRequirements: dto.dataRequirements ?? previous.dataRequirements,
      securityRequirements: dto.securityRequirements ?? previous.securityRequirements,
      acceptanceCriteria: dto.acceptanceCriteria ?? previous.acceptanceCriteria,
    };

    let specification: ProductSpecification;
    try {
      specification = await this.prisma.$transaction(async (tx) => {
        const created = await tx.productSpecification.create({
          data: {
            productId: previous.productId,
            reference: previous.reference,
            ...fields,
            version: previous.version + 1,
            previousVersionId: previous.id,
            reviewState: 'DRAFT',
            createdBy: user.userId,
          },
        });
        await tx.activityEvent.create({
          data: {
            orgId: product.orgId,
            entityType: 'product_specification',
            entityId: created.id,
            actorId: user.userId,
            eventType: 'product.specification_version_created',
            beforeJson: toSpecification(previous) as unknown as Prisma.InputJsonObject,
            afterJson: toSpecification(created) as unknown as Prisma.InputJsonObject,
          },
        });
        if (idempotencyKey) {
          await storeResponse(
            tx,
            user.userId,
            'POST /engineering/specifications/{id}/versions',
            idempotencyKey,
            requestHash,
            toSpecification(created),
          );
        }
        return created;
      });
    } catch (error) {
      if (idempotencyKey && lostRace(error)) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }
      this.throwDuplicate(error, 'specification_reference_version_taken');
    }

    const response = toSpecification(specification);
    await this.audit(
      user,
      'PRODUCT_SPECIFICATION_VERSION_CREATED',
      'product_specifications',
      specification.id,
      { ...response },
      sourceIp,
      { ...toSpecification(previous) },
    );
    return response;
  }

  async listRepositories(
    user: AuthenticatedUser,
    query: ListRepositoriesQueryDto,
  ): Promise<ProductRepositoryListDto> {
    await this.products.requireProductAccess(user, query.productId, 'product.read');
    const repositories = await this.prisma.productRepository.findMany({
      where: { productId: query.productId, deletedAt: null },
      orderBy: [{ repositoryOwner: 'asc' }, { repositoryName: 'asc' }],
    });
    return { data: repositories.map(toRepository) };
  }

  async createRepository(
    user: AuthenticatedUser,
    dto: CreateRepositoryDto,
    { idempotencyKey, sourceIp }: { idempotencyKey?: string; sourceIp?: string } = {},
  ): Promise<ProductRepositoryResponseDto> {
    checkIdempotencyKey(idempotencyKey);
    const product = await this.products.requireProductAccess(
      user,
      dto.productId,
      'product.update',
    );
    const parsed = parseGitHubRepository(dto.repositoryUrl);
    const requestHash = requestHashOf([
      dto.productId,
      parsed.repositoryUrl,
      dto.defaultBranch,
    ]);
    const replay = (key: string) =>
      replayStored<ProductRepositoryResponseDto>(
        this.prisma,
        user.userId,
        'POST /engineering/repositories',
        key,
        requestHash,
      );
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }
    let repository: ProductRepository;
    try {
      repository = await this.prisma.$transaction(async (tx) => {
        const created = await tx.productRepository.create({
          data: {
            productId: dto.productId,
            repositoryUrl: parsed.repositoryUrl,
            repositoryOwner: parsed.repositoryOwner,
            repositoryName: parsed.repositoryName,
            defaultBranch: dto.defaultBranch,
            integrationStatus: 'REGISTERED',
            createdBy: user.userId,
          },
        });
        await tx.activityEvent.create({
          data: {
            orgId: product.orgId,
            entityType: 'product_repository',
            entityId: created.id,
            actorId: user.userId,
            eventType: 'product.repository_registered',
            afterJson: toRepository(created) as unknown as Prisma.InputJsonObject,
          },
        });
        if (idempotencyKey) {
          await storeResponse(
            tx,
            user.userId,
            'POST /engineering/repositories',
            idempotencyKey,
            requestHash,
            toRepository(created),
          );
        }
        return created;
      });
    } catch (error) {
      if (idempotencyKey && lostRace(error)) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }
      this.throwDuplicate(error, 'repository_url_taken');
    }

    const response = toRepository(repository);
    await this.audit(
      user,
      'PRODUCT_REPOSITORY_REGISTERED',
      'product_repositories',
      repository.id,
      { ...response },
      sourceIp,
    );
    return response;
  }

  private throwDuplicate(error: unknown, code: string): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ConflictException({
        error: code,
        message: 'A record with the same unique reference already exists',
      });
    }
    throw error;
  }

  private async audit(
    user: AuthenticatedUser,
    actionType: string,
    affectedEntity: string,
    recordId: string,
    newValue: Record<string, unknown>,
    sourceIp?: string,
    previousValue: Record<string, unknown> | null = null,
  ): Promise<void> {
    try {
      await this.auditWriter.write({
        actorId: user.userId,
        actionType,
        affectedEntity,
        affectedRecordId: recordId,
        previousValue,
        newValue,
        sourceIp,
        sessionId: user.sessionId,
        result: 'SUCCESS',
        correlationId: randomUUID(),
      });
    } catch (error) {
      this.logger.error(
        `Audit write failed (${actionType} ${recordId})`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
