import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ProductRepository, ProductSpecification } from '@prisma/client';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { requestHashOf } from '../tasks/idempotency';
import { EngineeringService } from './engineering.service';

const now = new Date('2026-12-19T10:00:00Z');
const product = {
  id: '39b48dd1-0911-45b7-8fd1-1f12a95dbe21',
  orgId: 'org-1',
  division: 'Engineering',
};
const specification = {
  id: 'b0679d74-d87f-4cf2-a36e-8634f30233bd',
  productId: product.id,
  reference: 'INDUS-CORE-SPEC',
  title: 'IndusChain Core specification',
  objective: 'Define the core platform',
  functionalRequirements: ['Create users'],
  nonFunctionalRequirements: ['Support 99.9% availability'],
  architectureNotes: null,
  apiRequirements: ['POST /users'],
  dataRequirements: ['Store account records'],
  securityRequirements: ['Authenticate requests'],
  acceptanceCriteria: ['The API accepts a valid request'],
  version: 1,
  previousVersionId: null,
  reviewState: 'DRAFT',
  createdBy: 'user-1',
  createdAt: now,
  updatedAt: now,
  deletedAt: null,
} as ProductSpecification;
const repository = {
  id: '412d336c-5df7-4bad-b397-1c74c79b6302',
  productId: product.id,
  repositoryUrl: 'https://github.com/indus-dynamics/indus-chain',
  repositoryOwner: 'indus-dynamics',
  repositoryName: 'indus-chain',
  defaultBranch: 'main',
  integrationStatus: 'REGISTERED',
  lastSyncedAt: null,
  createdBy: 'user-1',
  createdAt: now,
  updatedAt: now,
  deletedAt: null,
} as ProductRepository;
const user = {
  userId: 'user-1',
  sessionId: 'session-1',
  permissions: ['product.read', 'product.update'],
  scopeDivisions: ['Engineering'],
} as AuthenticatedUser;

function setup() {
  const tx = {
    productSpecification: {
      create: jest.fn().mockResolvedValue(specification),
    },
    productRepository: {
      create: jest.fn().mockResolvedValue(repository),
    },
    activityEvent: { create: jest.fn() },
    idempotencyKey: { create: jest.fn() },
  };
  const prisma = {
    productSpecification: {
      findMany: jest.fn().mockResolvedValue([specification]),
      findFirst: jest.fn().mockResolvedValue(specification),
    },
    productRepository: {
      findMany: jest.fn().mockResolvedValue([repository]),
    },
    idempotencyKey: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
  };
  const products = {
    requireProductAccess: jest.fn().mockResolvedValue(product),
  };
  const audit = { write: jest.fn() };
  const service = new EngineeringService(prisma as never, products as never, audit);
  return { service, prisma, tx, products, audit };
}

const specificationDto = {
  productId: product.id,
  reference: specification.reference,
  title: specification.title,
  objective: specification.objective,
  functionalRequirements: specification.functionalRequirements,
  nonFunctionalRequirements: specification.nonFunctionalRequirements,
  apiRequirements: specification.apiRequirements,
  dataRequirements: specification.dataRequirements,
  securityRequirements: specification.securityRequirements,
  acceptanceCriteria: specification.acceptanceCriteria,
};

describe('EngineeringService', () => {
  it('creates an initial specification version and records activity/audit', async () => {
    const { service, tx, products, audit } = setup();

    const result = await service.createSpecification(user, specificationDto, {
      idempotencyKey: 'create-spec-1',
    });

    expect(products.requireProductAccess).toHaveBeenCalledWith(
      user,
      product.id,
      'product.update',
    );
    expect(tx.productSpecification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        productId: product.id,
        reference: specification.reference,
        version: 1,
        previousVersionId: null,
        reviewState: 'DRAFT',
        createdBy: user.userId,
      }),
    });
    expect(tx.activityEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventType: 'product.specification_created',
      }),
    });
    expect(tx.idempotencyKey.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        endpoint: 'POST /engineering/specifications',
        key: 'create-spec-1',
      }),
    });
    expect(result).toMatchObject({
      id: specification.id,
      version: 1,
      reviewState: 'DRAFT',
    });

    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'PRODUCT_SPECIFICATION_CREATED' }),
    );
  });

  it('replays a matching specification idempotency key', async () => {
    const { service, prisma, tx } = setup();
    const response = {
      id: specification.id,
      productId: specification.productId,
      reference: specification.reference,
      title: specification.title,
      objective: specification.objective,
      functionalRequirements: specification.functionalRequirements,
      nonFunctionalRequirements: specification.nonFunctionalRequirements,
      architectureNotes: null,
      apiRequirements: specification.apiRequirements,
      dataRequirements: specification.dataRequirements,
      securityRequirements: specification.securityRequirements,
      acceptanceCriteria: specification.acceptanceCriteria,
      version: 1,
      previousVersionId: null,
      reviewState: 'DRAFT',
      createdBy: specification.createdBy,
      createdAt: specification.createdAt.toISOString(),
      updatedAt: specification.updatedAt.toISOString(),
    };
    prisma.idempotencyKey.findUnique.mockResolvedValue({
      requestHash: requestHashOf([
        specificationDto.productId,
        specificationDto.reference,
        specificationDto.title,
        specificationDto.objective,
        specificationDto.functionalRequirements,
        specificationDto.nonFunctionalRequirements,
        null,
        specificationDto.apiRequirements,
        specificationDto.dataRequirements,
        specificationDto.securityRequirements,
        specificationDto.acceptanceCriteria,
      ]),
      responseBody: response,
    });

    await expect(
      service.createSpecification(user, specificationDto, {
        idempotencyKey: 'create-spec-1',
      }),
    ).resolves.toEqual(response);
    expect(tx.productSpecification.create).not.toHaveBeenCalled();
  });

  it('creates a version that preserves omitted fields and links to the previous version', async () => {
    const { service, prisma, tx, audit } = setup();
    const versionTwo = {
      ...specification,
      id: '535fb600-27d9-4e5d-b545-52620c262c1b',
      version: 2,
      previousVersionId: specification.id,
      title: 'Updated title',
    };
    tx.productSpecification.create.mockResolvedValue(versionTwo);

    const result = await service.createSpecificationVersion(user, specification.id, {
      title: 'Updated title',
    });

    expect(prisma.productSpecification.findFirst).toHaveBeenCalledWith({
      where: { id: specification.id, deletedAt: null },
    });
    expect(tx.productSpecification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        reference: specification.reference,
        title: 'Updated title',
        objective: specification.objective,
        functionalRequirements: specification.functionalRequirements,
        version: 2,
        previousVersionId: specification.id,
      }),
    });
    expect(result).toMatchObject({ version: 2, title: 'Updated title' });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: 'PRODUCT_SPECIFICATION_VERSION_CREATED',
      }),
    );
  });

  it('rejects an empty specification version', async () => {
    const { service, tx } = setup();

    await expect(
      service.createSpecificationVersion(user, specification.id, {}),
    ).rejects.toThrow(BadRequestException);
    expect(tx.productSpecification.create).not.toHaveBeenCalled();
  });

  it('returns 404 for a missing previous specification', async () => {
    const { service, prisma } = setup();
    prisma.productSpecification.findFirst.mockResolvedValue(null);

    await expect(
      service.createSpecificationVersion(user, specification.id, {
        title: 'Updated',
      }),
    ).rejects.toThrow(NotFoundException);
  });

  it('registers a normalized public GitHub repository without credentials', async () => {
    const { service, tx, audit } = setup();

    const result = await service.createRepository(user, {
      productId: product.id,
      repositoryUrl: 'https://github.com/indus-dynamics/indus-chain.git/',
      defaultBranch: 'main',
    });

    expect(tx.productRepository.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        repositoryUrl: 'https://github.com/indus-dynamics/indus-chain',
        repositoryOwner: 'indus-dynamics',
        repositoryName: 'indus-chain',
        defaultBranch: 'main',
        integrationStatus: 'REGISTERED',
      }),
    });
    expect(result).toMatchObject({
      repositoryUrl: 'https://github.com/indus-dynamics/indus-chain',
      repositoryOwner: 'indus-dynamics',
      repositoryName: 'indus-chain',
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'PRODUCT_REPOSITORY_REGISTERED' }),
    );
  });

  it.each([
    'https://user:secret@github.com/indus-dynamics/indus-chain',
    'https://github.com/indus-dynamics',
    'https://gitlab.com/indus-dynamics/indus-chain',
    'https://github.com/indus-dynamics/indus-chain?token=secret',
  ])('rejects unsafe or non-canonical repository URL %s', async (url) => {
    const { service, tx } = setup();

    await expect(
      service.createRepository(user, {
        productId: product.id,
        repositoryUrl: url,
        defaultBranch: 'main',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(tx.productRepository.create).not.toHaveBeenCalled();
  });

  it('lists specifications and repositories within the product access boundary', async () => {
    const { service, prisma, products } = setup();

    await expect(
      service.listSpecifications(user, { productId: product.id }),
    ).resolves.toMatchObject({
      data: [expect.objectContaining({ reference: specification.reference })],
    });
    await expect(
      service.listRepositories(user, { productId: product.id }),
    ).resolves.toMatchObject({
      data: [expect.objectContaining({ repositoryName: 'indus-chain' })],
    });
    expect(products.requireProductAccess).toHaveBeenCalledWith(
      user,
      product.id,
      'product.read',
    );
    expect(prisma.productSpecification.findMany).toHaveBeenCalledWith({
      where: { productId: product.id, deletedAt: null },
      orderBy: [{ reference: 'asc' }, { version: 'desc' }],
    });
  });
});
