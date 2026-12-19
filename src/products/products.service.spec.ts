import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Product, UserStatus } from '@prisma/client';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { requestHashOf } from '../tasks/idempotency';
import { ProductsService } from './products.service';

const now = new Date('2026-12-19T10:00:00Z');
const product = {
  id: '39b48dd1-0911-45b7-8fd1-1f12a95dbe21',
  orgId: 'org-1',
  reference: 'INDUS-CORE',
  name: 'IndusChain Core',
  description: null,
  ownerId: 'owner-1',
  division: 'Engineering',
  status: 'ACTIVE',
  stage: 'DEVELOPMENT',
  currentVersion: '1.0.0',
  createdBy: 'user-1',
  createdAt: now,
  updatedAt: now,
  deletedAt: null,
} as Product;
const productModuleRecord = {
  id: '649d8eca-7bf4-40f3-b631-3732cb635c2a',
  productId: product.id,
  key: 'CORE',
  name: 'Core',
  description: null,
  position: 0,
  createdBy: 'user-1',
  createdAt: now,
  updatedAt: now,
  deletedAt: null,
};
const feature = {
  id: 'f9c4a030-8f25-4c54-a09e-6bcfd8511d8a',
  productId: product.id,
  moduleId: productModuleRecord.id,
  reference: 'CORE-AUTH',
  title: 'Authentication',
  description: null,
  priority: 'HIGH',
  status: 'PLANNED',
  createdBy: 'user-1',
  createdAt: now,
  updatedAt: now,
  deletedAt: null,
};
const roadmapItem = {
  id: 'b836a84b-0053-4ee3-8db7-2e6b29f73025',
  productId: product.id,
  featureId: feature.id,
  targetRelease: '1.1.0',
  milestone: 'Private beta',
  plannedStartAt: now,
  plannedEndAt: new Date('2027-01-19T10:00:00Z'),
  actualStartAt: null,
  actualEndAt: null,
  createdBy: 'user-1',
  createdAt: now,
  updatedAt: now,
  deletedAt: null,
  feature: { reference: feature.reference, title: feature.title },
};

const user = {
  userId: 'user-1',
  sessionId: 'session-1',
  permissions: ['product.read', 'product.create', 'product.update'],
  scopeDivisions: ['Engineering'],
} as AuthenticatedUser;

function setup() {
  const tx = {
    product: {
      create: jest.fn().mockResolvedValue(product),
      update: jest.fn().mockResolvedValue(product),
    },
    productModule: {
      aggregate: jest.fn().mockResolvedValue({ _max: { position: null } }),
      create: jest.fn().mockResolvedValue(productModuleRecord),
    },
    productFeature: {
      create: jest.fn().mockResolvedValue(feature),
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        ...feature,
        dependencies: [],
      }),
    },
    productFeatureDependency: { createMany: jest.fn() },
    productRoadmap: {
      create: jest.fn().mockResolvedValue(roadmapItem),
    },
    activityEvent: { create: jest.fn() },
    idempotencyKey: { create: jest.fn() },
  };
  const prisma = {
    organization: {
      findFirst: jest.fn().mockResolvedValue({ id: 'org-1' }),
    },
    user: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'owner-1',
        status: UserStatus.ACTIVE,
        userRoles: [{ scopeDivision: 'Engineering' }],
      }),
    },
    product: {
      findMany: jest.fn().mockResolvedValue([product]),
      findFirst: jest.fn().mockResolvedValue(product),
    },
    productModule: {
      findMany: jest.fn().mockResolvedValue([productModuleRecord]),
      findFirst: jest.fn().mockResolvedValue({ id: productModuleRecord.id }),
    },
    productFeature: {
      findMany: jest.fn().mockResolvedValue([{ ...feature, dependencies: [] }]),
      findFirst: jest.fn().mockResolvedValue({ id: feature.id }),
    },
    productRoadmap: {
      findMany: jest.fn().mockResolvedValue([roadmapItem]),
    },
    idempotencyKey: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
  };
  const audit = { write: jest.fn() };
  const service = new ProductsService(prisma as never, audit);
  return { service, prisma, tx, audit };
}

describe('ProductsService', () => {
  it('creates a product with activity and audit records for an allowed division', async () => {
    const { service, prisma, tx, audit } = setup();

    const result = await service.create(
      user,
      {
        reference: 'INDUS-CORE',
        name: 'IndusChain Core',
        ownerId: 'owner-1',
        division: 'Engineering',
        status: 'ACTIVE',
        stage: 'DEVELOPMENT',
        currentVersion: '1.0.0',
      },
      { idempotencyKey: 'create-product-1', sourceIp: '127.0.0.1' },
    );

    expect(prisma.user.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'owner-1', deletedAt: null },
        select: expect.objectContaining({
          userRoles: { select: { scopeDivision: true } },
        }),
      }),
    );
    expect(tx.product.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orgId: 'org-1',
        reference: 'INDUS-CORE',
        division: 'Engineering',
        createdBy: 'user-1',
      }),
    });
    expect(tx.idempotencyKey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          endpoint: 'POST /products',
          key: 'create-product-1',
        }),
      }),
    );
    expect(tx.activityEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventType: 'product.created',
        entityId: product.id,
      }),
    });

    expect(result).toMatchObject({ reference: 'INDUS-CORE', ownerId: 'owner-1' });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: 'PRODUCT_CREATED',
        sourceIp: '127.0.0.1',
      }),
    );
  });

  it('replays a matching idempotency key without creating another product', async () => {
    const { service, prisma, tx } = setup();
    const dto = {
      reference: 'INDUS-CORE',
      name: 'IndusChain Core',
      ownerId: 'owner-1',
      division: 'Engineering',
      status: 'ACTIVE',
      stage: 'DEVELOPMENT',
      currentVersion: '1.0.0',
    };
    const response = {
      id: product.id,
      orgId: product.orgId,
      reference: product.reference,
      name: product.name,
      description: null,
      ownerId: product.ownerId,
      division: product.division,
      status: product.status,
      stage: product.stage,
      currentVersion: product.currentVersion,
      createdBy: product.createdBy,
      createdAt: product.createdAt.toISOString(),
      updatedAt: product.updatedAt.toISOString(),
    };
    prisma.idempotencyKey.findUnique.mockResolvedValue({
      requestHash: requestHashOf([
        dto.reference,
        dto.name,
        null,
        dto.ownerId,
        dto.division,
        dto.status,
        dto.stage,
        dto.currentVersion,
      ]),
      responseBody: response,
    });

    await expect(
      service.create(user, dto, { idempotencyKey: 'create-product-1' }),
    ).resolves.toEqual(response);
    expect(tx.product.create).not.toHaveBeenCalled();
  });

  it('refuses create outside the caller division scope', async () => {
    const { service, prisma, tx } = setup();

    await expect(
      service.create(user, {
        reference: 'OTHER',
        name: 'Other',
        ownerId: 'owner-1',
        division: 'Finance',
        status: 'ACTIVE',
        stage: 'PLANNING',
        currentVersion: '1.0.0',
      }),
    ).rejects.toThrow(ForbiddenException);

    expect(prisma.organization.findFirst).not.toHaveBeenCalled();
    expect(tx.product.create).not.toHaveBeenCalled();
  });

  it('filters cursor-paginated results by the caller division scope', async () => {
    const { service, prisma } = setup();
    prisma.product.findMany.mockResolvedValue([product, { ...product, id: 'next' }]);

    const result = await service.list(user, { limit: 1 });

    expect(prisma.product.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          orgId: 'org-1',
          deletedAt: null,
          division: { in: ['Engineering'], mode: 'insensitive' },
        }),
        take: 2,
      }),
    );
    expect(result.data).toHaveLength(1);
    expect(result.nextCursor).toBeTruthy();
  });

  it('does not disclose products outside the caller division scope', async () => {
    const { service, prisma } = setup();
    const outsideScope = { ...product, division: 'Finance' };
    prisma.product.findFirst.mockResolvedValue(outsideScope);

    await expect(service.get(user, product.id)).rejects.toThrow(NotFoundException);
  });

  it('refuses moving a product into an inaccessible division', async () => {
    const { service, tx } = setup();

    await expect(
      service.update(user, product.id, { division: 'Finance' }),
    ).rejects.toThrow(ForbiddenException);

    expect(tx.product.update).not.toHaveBeenCalled();
  });

  it('updates product metadata and records the activity change', async () => {
    const { service, tx, audit } = setup();
    tx.product.update.mockResolvedValue({ ...product, name: 'Updated product' });

    const result = await service.update(user, product.id, {
      name: 'Updated product',
    });

    expect(tx.product.update).toHaveBeenCalledWith({
      where: { id: product.id },
      data: { name: 'Updated product' },
    });
    expect(tx.activityEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventType: 'product.updated',
        beforeJson: expect.objectContaining({ name: 'IndusChain Core' }),
        afterJson: expect.objectContaining({ name: 'Updated product' }),
      }),
    });
    expect(result.name).toBe('Updated product');
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'PRODUCT_UPDATED' }),
    );
  });

  it('creates a module under an accessible product and records its audit trail', async () => {
    const { service, prisma, tx, audit } = setup();
    tx.productModule.aggregate.mockResolvedValue({ _max: { position: 4 } });

    await expect(
      service.createModule(user, product.id, {
        key: 'CORE',
        name: 'Core',
      }),
    ).resolves.toMatchObject({ id: productModuleRecord.id, productId: product.id });

    expect(tx.productModule.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        productId: product.id,
        key: 'CORE',
        createdBy: user.userId,
        position: 5,
      }),
    });
    expect(tx.activityEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventType: 'product.module_created',
        entityId: productModuleRecord.id,
      }),
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'PRODUCT_MODULE_CREATED' }),
    );

    prisma.productModule.findMany.mockResolvedValue([productModuleRecord]);
    await expect(service.listModules(user, product.id)).resolves.toEqual({
      data: [
        expect.objectContaining({
          id: productModuleRecord.id,
          key: 'CORE',
          position: 0,
        }),
      ],
    });
  });

  it('creates a feature with only same-product dependencies', async () => {
    const { service, prisma, tx, audit } = setup();
    const dependencyId = 'c0d78385-8aa1-40f8-8dda-bf5422955e04';
    prisma.productFeature.findMany.mockResolvedValue([{ id: dependencyId }]);
    tx.productFeature.findUniqueOrThrow.mockResolvedValue({
      ...feature,
      dependencies: [{ dependsOnFeatureId: dependencyId }],
    });

    const result = await service.createFeature(user, product.id, {
      reference: 'CORE-AUTH',
      title: 'Authentication',
      moduleId: productModuleRecord.id,
      priority: 'HIGH',
      status: 'PLANNED',
      dependsOnFeatureIds: [dependencyId],
    });

    expect(prisma.productModule.findFirst).toHaveBeenCalledWith({
      where: {
        id: productModuleRecord.id,
        productId: product.id,
        deletedAt: null,
      },
      select: { id: true },
    });
    expect(tx.productFeatureDependency.createMany).toHaveBeenCalledWith({
      data: [
        {
          productId: product.id,
          featureId: feature.id,
          dependsOnFeatureId: dependencyId,
        },
      ],
    });
    expect(result.dependsOnFeatureIds).toEqual([dependencyId]);
    expect(tx.activityEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ eventType: 'product.feature_created' }),
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'PRODUCT_FEATURE_CREATED' }),
    );
  });

  it('rejects dependencies that are not active features in the same product', async () => {
    const { service, prisma, tx } = setup();
    prisma.productFeature.findMany.mockResolvedValue([]);

    await expect(
      service.createFeature(user, product.id, {
        reference: 'OTHER',
        title: 'Other feature',
        priority: 'NORMAL',
        status: 'PLANNED',
        dependsOnFeatureIds: ['c0d78385-8aa1-40f8-8dda-bf5422955e04'],
      }),
    ).rejects.toThrow('dependsOnFeatureIds must refer to existing features');
    expect(tx.productFeature.create).not.toHaveBeenCalled();
  });

  it('rejects a module that belongs to a different product', async () => {
    const { service, prisma, tx } = setup();
    prisma.productModule.findFirst.mockResolvedValue(null);

    await expect(
      service.createFeature(user, product.id, {
        reference: 'OTHER',
        title: 'Other feature',
        moduleId: productModuleRecord.id,
        priority: 'NORMAL',
        status: 'PLANNED',
      }),
    ).rejects.toThrow('moduleId must belong to this product');
    expect(tx.productFeature.create).not.toHaveBeenCalled();
  });

  it('creates and lists roadmap items with planned and actual timing fields', async () => {
    const { service, prisma, tx, audit } = setup();

    const result = await service.createRoadmapItem(user, product.id, {
      featureId: feature.id,
      targetRelease: '1.1.0',
      milestone: 'Private beta',
      plannedStartAt: now.toISOString(),
      plannedEndAt: '2027-01-19T10:00:00Z',
    });

    expect(tx.productRoadmap.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        productId: product.id,
        featureId: feature.id,
        targetRelease: '1.1.0',
        milestone: 'Private beta',
        plannedStartAt: now,
        plannedEndAt: new Date('2027-01-19T10:00:00Z'),
      }),
      include: { feature: { select: { reference: true, title: true } } },
    });
    expect(result).toMatchObject({
      featureReference: feature.reference,
      actualStartAt: null,
      actualEndAt: null,
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'PRODUCT_ROADMAP_ITEM_CREATED' }),
    );

    prisma.productRoadmap.findMany.mockResolvedValue([roadmapItem]);
    await expect(service.listRoadmap(user, product.id)).resolves.toMatchObject({
      data: [
        expect.objectContaining({
          targetRelease: '1.1.0',
          milestone: 'Private beta',
        }),
      ],
    });
  });

  it('rejects a roadmap date range where the planned end precedes the start', async () => {
    const { service, tx } = setup();

    await expect(
      service.createRoadmapItem(user, product.id, {
        featureId: feature.id,
        targetRelease: '1.1.0',
        milestone: 'Private beta',
        plannedStartAt: '2027-01-19T10:00:00Z',
        plannedEndAt: now.toISOString(),
      }),
    ).rejects.toThrow('plannedStartAt must be before plannedEndAt');
    expect(tx.productRoadmap.create).not.toHaveBeenCalled();
  });

  it('rejects a roadmap feature from another product', async () => {
    const { service, prisma, tx } = setup();
    prisma.productFeature.findFirst.mockResolvedValue(null);

    await expect(
      service.createRoadmapItem(user, product.id, {
        featureId: feature.id,
        targetRelease: '1.1.0',
        milestone: 'Private beta',
      }),
    ).rejects.toThrow('featureId must refer to an active feature in this product');
    expect(tx.productRoadmap.create).not.toHaveBeenCalled();
  });
});
