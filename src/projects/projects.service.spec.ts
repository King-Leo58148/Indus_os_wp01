import { ForbiddenException, HttpException, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ProjectsService } from './projects.service';

const now = new Date('2026-12-18T10:00:00Z');
const project = {
  id: 'p1',
  orgId: 'org-1',
  name: 'Ops',
  key: 'OPS',
  description: null,
  status: 'ACTIVE',
  createdBy: 'manager-1',
  createdAt: now,
  updatedAt: now,
  deletedAt: null,
};
const user = { userId: 'manager-1', roles: ['MANAGER'], sessionId: 's' } as never;
const p2002 = () =>
  new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '5' });
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => ({ status: 0, error: undefined as string | undefined }),
    (err: HttpException) => ({
      status: err.getStatus(),
      error: (err.getResponse() as { error?: string }).error,
    }),
  );

function setup() {
  const tx = {
    project: { create: jest.fn().mockResolvedValue(project) },
    projectMember: { create: jest.fn() },
    taskList: {
      aggregate: jest.fn().mockResolvedValue({ _max: { position: 2 } }),
      create: jest.fn().mockImplementation(async ({ data }) => ({
        id: 'l1',
        createdAt: now,
        ...data,
      })),
    },
    activityEvent: { create: jest.fn() },
  };
  const prisma = {
    organization: { findFirst: jest.fn().mockResolvedValue({ id: 'org-1' }) },
    project: { findFirst: jest.fn().mockResolvedValue(project) },
    projectMember: {
      findMany: jest.fn().mockResolvedValue([
        { userId: 'u2', role: 'MEMBER' },
        { userId: 'u1', role: 'ADMIN' },
      ]),
    },
    user: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ id: 'u3', fullName: 'Ama', status: 'ACTIVE' }),
      findMany: jest.fn().mockResolvedValue([
        { id: 'u1', fullName: 'Zed' },
        { id: 'u2', fullName: 'Abe' },
      ]),
    },
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
  };
  const access = {
    canInOrganisation: jest.fn().mockResolvedValue(true),
    assertCan: jest.fn().mockResolvedValue(undefined),
  };
  const audit = { write: jest.fn() };
  const notifications = { publish: jest.fn() };
  const service = new ProjectsService(
    prisma as never,
    access as never,
    audit,
    notifications,
  );
  return { service, prisma, tx, access, audit, notifications };
}

describe('ProjectsService.create', () => {
  const dto = { name: 'Ops', key: 'OPS' };

  it('creates the project with the creator as its admin, then activity and audit', async () => {
    const { service, tx, access, audit } = setup();

    const result = await service.create(user, dto, { sourceIp: 'ip' });

    expect(access.canInOrganisation).toHaveBeenCalledWith(user, 'project.create');
    expect(tx.project.create).toHaveBeenCalledWith({
      data: {
        orgId: 'org-1',
        name: 'Ops',
        key: 'OPS',
        description: null,
        createdBy: 'manager-1',
        members: { create: { userId: 'manager-1', role: 'ADMIN' } },
      },
    });
    expect(result).toMatchObject({ id: 'p1', key: 'OPS', status: 'ACTIVE' });
    expect(tx.activityEvent.create.mock.calls[0][0].data.eventType).toBe(
      'project.created',
    );
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'PROJECT_CREATED', sourceIp: 'ip' }),
    );
  });

  it('refuses without project.create and writes nothing', async () => {
    const { service, access, prisma } = setup();
    access.canInOrganisation.mockResolvedValue(false);

    await expect(service.create(user, dto)).rejects.toThrow(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers 409 project_key_taken for a key already used', async () => {
    const { service, tx } = setup();
    tx.project.create.mockRejectedValue(p2002());

    expect(await failure(service.create(user, dto))).toEqual({
      status: 409,
      error: 'project_key_taken',
    });
  });

  it('answers 500 when no organisation exists', async () => {
    const { service, prisma } = setup();
    prisma.organization.findFirst.mockResolvedValue(null);

    expect((await failure(service.create(user, dto))).status).toBe(500);
  });
});

describe('ProjectsService.listMembers', () => {
  it('lists members by name after checking project.member.read', async () => {
    const { service, access } = setup();

    const { data } = await service.listMembers(user, 'p1');

    expect(access.assertCan).toHaveBeenCalledWith(user, 'p1', 'project.member.read');
    expect(data).toEqual([
      { userId: 'u2', role: 'MEMBER', fullName: 'Abe' },
      { userId: 'u1', role: 'ADMIN', fullName: 'Zed' },
    ]);
  });

  it('answers 404 for a missing project before checking access', async () => {
    const { service, prisma, access } = setup();
    prisma.project.findFirst.mockResolvedValue(null);

    expect((await failure(service.listMembers(user, 'nope'))).status).toBe(404);
    expect(access.assertCan).not.toHaveBeenCalled();
  });
});

describe('ProjectsService.addMember', () => {
  it('adds the member (MEMBER by default), records activity, audits and tells them', async () => {
    const { service, tx, access, audit, notifications } = setup();

    const result = await service.addMember(user, 'p1', { userId: 'u3' });

    expect(access.assertCan).toHaveBeenCalledWith(user, 'p1', 'project.member.add');
    expect(tx.projectMember.create).toHaveBeenCalledWith({
      data: { projectId: 'p1', userId: 'u3', role: 'MEMBER' },
    });
    expect(result).toEqual({ userId: 'u3', role: 'MEMBER', fullName: 'Ama' });
    expect(tx.activityEvent.create.mock.calls[0][0].data.eventType).toBe(
      'project.member_added',
    );
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'PROJECT_MEMBER_ADDED' }),
    );
    expect(notifications.publish).toHaveBeenCalledWith(
      expect.objectContaining({ recipientUserId: 'u3', referenceId: 'p1' }),
    );
  });

  it.each([
    ['a missing user', null],
    ['a suspended user', { id: 'u3', fullName: 'Ama', status: 'SUSPENDED' }],
  ])('answers 400 for %s', async (_n, found) => {
    const { service, prisma } = setup();
    prisma.user.findFirst.mockResolvedValue(found);

    expect((await failure(service.addMember(user, 'p1', { userId: 'u3' }))).status).toBe(
      400,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers 409 already_member, and 409 project_archived', async () => {
    const { service, tx, prisma } = setup();
    tx.projectMember.create.mockRejectedValue(p2002());
    expect(await failure(service.addMember(user, 'p1', { userId: 'u3' }))).toEqual({
      status: 409,
      error: 'already_member',
    });

    prisma.project.findFirst.mockResolvedValue({ ...project, status: 'ARCHIVED' });
    expect((await failure(service.addMember(user, 'p1', { userId: 'u3' }))).error).toBe(
      'project_archived',
    );
  });

  it('refuses without project.member.add', async () => {
    const { service, access, prisma } = setup();
    access.assertCan.mockRejectedValue(new ForbiddenException());

    expect((await failure(service.addMember(user, 'p1', { userId: 'u3' }))).status).toBe(
      403,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('does not notify someone who adds themselves, and survives a failed notice', async () => {
    const { service, notifications } = setup();
    await service.addMember(user, 'p1', { userId: 'manager-1' });
    expect(notifications.publish).not.toHaveBeenCalled();

    notifications.publish.mockRejectedValue(new Error('down'));
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    await expect(service.addMember(user, 'p1', { userId: 'u3' })).resolves.toBeDefined();
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });
});

describe('ProjectsService.createList', () => {
  it('puts a list without a position after the last one', async () => {
    const { service, tx, access, audit } = setup();

    const result = await service.createList(user, 'p1', { name: 'Backlog' });

    expect(access.assertCan).toHaveBeenCalledWith(user, 'p1', 'list.create');
    expect(tx.taskList.create).toHaveBeenCalledWith({
      data: { projectId: 'p1', name: 'Backlog', position: 3 },
    });
    expect(result).toMatchObject({ id: 'l1', position: 3 });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: 'LIST_CREATED',
        affectedEntity: 'task_lists',
      }),
    );
  });

  it('starts at 0 in an empty project, and keeps a position given', async () => {
    const { service, tx } = setup();
    tx.taskList.aggregate.mockResolvedValue({ _max: { position: null } });
    await service.createList(user, 'p1', { name: 'A' });
    await service.createList(user, 'p1', { name: 'B', position: 7 });

    expect(tx.taskList.create.mock.calls.map((c) => c[0].data.position)).toEqual([0, 7]);
  });

  it('refuses without list.create, and in an archived project', async () => {
    const { service, access, prisma } = setup();
    access.assertCan.mockRejectedValue(new ForbiddenException());
    expect((await failure(service.createList(user, 'p1', { name: 'A' }))).status).toBe(
      403,
    );

    prisma.project.findFirst.mockResolvedValue({ ...project, status: 'ARCHIVED' });
    expect((await failure(service.createList(user, 'p1', { name: 'A' }))).error).toBe(
      'project_archived',
    );
  });
});
