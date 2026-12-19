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
});
