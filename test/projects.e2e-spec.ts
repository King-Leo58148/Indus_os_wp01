import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaClient, UserStatus } from '@prisma/client';
import { randomUUID } from 'crypto';
import * as request from 'supertest';
import { seedAccess } from '../prisma/seed-access';
import { createTestApp } from './create-test-app';

// Several suites start the whole app at once, and the default 5 s hook limit is
// too short when the machine is busy.
jest.setTimeout(60_000);

interface TestUser {
  id: string;
  token: string;
}

describe('Projects: create, members, lists (e2e)', () => {
  const prisma = new PrismaClient();
  const createdUserIds: string[] = [];
  let app: INestApplication;
  let orgId: string;
  let users: Record<
    'admin' | 'manager' | 'employee' | 'orgViewer' | 'outsider',
    TestUser
  >;

  const createUser = async (
    role: string,
    status: UserStatus = 'ACTIVE',
  ): Promise<TestUser> => {
    const email = `${randomUUID()}@test.local`;
    const { id: roleId } = await prisma.role.findUniqueOrThrow({ where: { name: role } });
    const user = await prisma.user.create({
      data: {
        email,
        fullName: `User ${email.slice(0, 6)}`,
        status,
        userRoles: { create: { roleId } },
      },
    });
    createdUserIds.push(user.id);
    const session = await prisma.session.create({
      data: {
        userId: user.id,
        refreshTokenHash: 'unused',
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    const token = await app.get(JwtService).signAsync({
      sub: user.id,
      email,
      sessionId: session.id,
      mfaVerified: true,
    });
    return { id: user.id, token };
  };

  const call = (
    method: 'get' | 'post',
    user: TestUser | null,
    path: string,
    body?: object,
  ) => {
    const req = request(app.getHttpServer())[method](`/api/v1${path}`);
    if (user) req.set('Authorization', `Bearer ${user.token}`);
    return body ? req.send(body) : req;
  };
  const key = () => `P${randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`;
  const newProject = async (by: TestUser = users.manager) =>
    (await call('post', by, '/projects', { name: 'Ops', key: key() }).expect(201)).body
      .id as string;
  const join = (projectId: string, user: TestUser, role = 'MEMBER') =>
    prisma.projectMember.create({
      data: { projectId, userId: user.id, role: role as never },
    });

  beforeAll(async () => {
    app = await createTestApp();
    await prisma.role.createMany({
      data: [
        { name: 'SUPER_ADMIN', isPrivileged: true, isSystem: true },
        { name: 'EMPLOYEE', isSystem: true },
      ],
      skipDuplicates: true,
    });
    await seedAccess(prisma);
    // Users belong to no organisation yet, so a new project goes to the oldest
    // organisation. This one is dated in the past to be that organisation.
    ({ id: orgId } = await prisma.organization.create({
      data: {
        name: 'Projects test',
        slug: randomUUID(),
        createdAt: new Date('2000-01-01'),
      },
    }));
    users = {
      admin: await createUser('SUPER_ADMIN'),
      manager: await createUser('MANAGER'),
      employee: await createUser('EMPLOYEE'),
      orgViewer: await createUser('VIEWER'),
      outsider: await createUser('EMPLOYEE'),
    };
  });

  afterAll(async () => {
    await prisma.idempotencyKey.deleteMany({ where: { userId: { in: createdUserIds } } });
    await prisma.activityEvent.deleteMany({ where: { orgId } });
    await prisma.taskList.deleteMany({ where: { project: { orgId } } });
    await prisma.project.deleteMany({ where: { orgId } });
    await prisma.organization.delete({ where: { id: orgId } });
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    await prisma.$disconnect();
    await app?.close();
  });

  describe('POST /projects', () => {
    it.each([
      ['manager', () => users.manager],
      ['admin', () => users.admin],
    ])('lets a %s create a project, becoming its admin', async (_n, who) => {
      const k = key();
      const res = await call('post', who(), '/projects', {
        name: '  Operations ',
        key: k,
        description: 'Day-to-day work',
      }).expect(201);

      expect(res.body).toMatchObject({
        orgId,
        name: 'Operations',
        key: k,
        status: 'ACTIVE',
        createdBy: who().id,
      });
      const member = await prisma.projectMember.findUniqueOrThrow({
        where: { projectId_userId: { projectId: res.body.id, userId: who().id } },
      });
      expect(member.role).toBe('ADMIN');
      const events = await prisma.activityEvent.findMany({
        where: { entityId: res.body.id },
      });
      expect(events.map((e) => e.eventType)).toEqual(['project.created']);
      const audit = await prisma.auditEvent.findMany({
        where: { affectedRecordId: res.body.id, actionType: 'PROJECT_CREATED' },
      });
      expect(audit).toHaveLength(1);
    });

    it.each([
      ['employee', () => users.employee],
      ['org viewer', () => users.orgViewer],
    ])('refuses an %s with 403', async (_n, who) => {
      const k = key();
      await call('post', who(), '/projects', { name: 'X', key: k }).expect(403);
      expect(await prisma.project.count({ where: { key: k } })).toBe(0);
    });

    it('answers 401 without a token and 409 for a key in use', async () => {
      await call('post', null, '/projects', { name: 'X', key: key() }).expect(401);
      const k = key();
      await call('post', users.manager, '/projects', { name: 'A', key: k }).expect(201);
      const res = await call('post', users.admin, '/projects', {
        name: 'B',
        key: k,
      }).expect(409);
      expect(res.body.error).toBe('project_key_taken');
    });

    it.each([
      ['a lower-case key', { name: 'X', key: 'ops' }],
      ['a one-letter key', { name: 'X', key: 'O' }],
      ['a blank name', { name: '  ', key: 'OPSX' }],
      ['an unknown field', { name: 'X', key: 'OPSY', status: 'ARCHIVED' }],
    ])('answers 400 for %s', async (_n, body) => {
      await call('post', users.manager, '/projects', body).expect(400);
    });
  });

  describe('members', () => {
    it('lists members by name for anyone in the project, a viewer included', async () => {
      const projectId = await newProject();
      await join(projectId, users.employee);
      await join(projectId, users.orgViewer, 'VIEWER');

      const res = await call(
        'get',
        users.orgViewer,
        `/projects/${projectId}/members`,
      ).expect(200);

      expect(res.body.data.map((m: { userId: string }) => m.userId).sort()).toEqual(
        [users.manager.id, users.employee.id, users.orgViewer.id].sort(),
      );
      const names = res.body.data.map((m: { fullName: string }) => m.fullName);
      expect(names).toEqual(
        [...names].sort((a: string, b: string) => a.localeCompare(b)),
      );
    });

    it('refuses to list members to a non-member, 404 for an unknown project', async () => {
      const projectId = await newProject();
      await call('get', users.outsider, `/projects/${projectId}/members`).expect(403);
      await call('get', users.admin, `/projects/${randomUUID()}/members`).expect(404);
      await call('get', users.admin, '/projects/nope/members').expect(400);
    });

    it.each([
      ['the creating manager (project admin)', () => users.manager],
      ['an admin', () => users.admin],
    ])('lets %s add a member, who is told', async (_n, who) => {
      const projectId = await newProject();
      const added = await createUser('EMPLOYEE');

      const res = await call('post', who(), `/projects/${projectId}/members`, {
        userId: added.id,
        role: 'VIEWER',
      }).expect(201);

      expect(res.body).toMatchObject({ userId: added.id, role: 'VIEWER' });
      const notices = await prisma.notification.findMany({
        where: { recipientUserId: added.id, referenceId: projectId },
      });
      expect(notices).toHaveLength(1);
      const events = await prisma.activityEvent.findMany({
        where: { entityId: projectId, eventType: 'project.member_added' },
      });
      expect(events).toHaveLength(1);
    });

    it('lets a project admin who is not a manager add a member', async () => {
      const projectId = await newProject();
      await join(projectId, users.employee, 'ADMIN');
      const added = await createUser('EMPLOYEE');

      await call('post', users.employee, `/projects/${projectId}/members`, {
        userId: added.id,
      }).expect(201);
    });

    it.each([
      ['a member', 'MEMBER'],
      ['a viewer', 'VIEWER'],
    ])('refuses %s with 403', async (_n, role) => {
      const projectId = await newProject();
      await join(projectId, users.employee, role);
      const added = await createUser('EMPLOYEE');

      await call('post', users.employee, `/projects/${projectId}/members`, {
        userId: added.id,
      }).expect(403);
      await call('post', users.outsider, `/projects/${projectId}/members`, {
        userId: added.id,
      }).expect(403);
      expect(await prisma.projectMember.count({ where: { userId: added.id } })).toBe(0);
    });

    it('answers 409 already_member, 400 for unknown or inactive users and bad roles', async () => {
      const projectId = await newProject();
      const added = await createUser('EMPLOYEE');
      const inactive = await createUser('EMPLOYEE', 'SUSPENDED');
      const path = `/projects/${projectId}/members`;
      await call('post', users.manager, path, { userId: added.id }).expect(201);

      const again = await call('post', users.manager, path, { userId: added.id }).expect(
        409,
      );
      expect(again.body.error).toBe('already_member');
      await call('post', users.manager, path, { userId: randomUUID() }).expect(400);
      await call('post', users.manager, path, { userId: inactive.id }).expect(400);
      await call('post', users.manager, path, { userId: added.id, role: 'OWNER' }).expect(
        400,
      );
    });
  });

  describe('POST /projects/{id}/lists', () => {
    it('lets a member create lists, each after the last', async () => {
      const projectId = await newProject();
      await join(projectId, users.employee);
      const path = `/projects/${projectId}/lists`;

      const first = await call('post', users.employee, path, { name: 'Backlog' }).expect(
        201,
      );
      const second = await call('post', users.employee, path, { name: 'Sprint' }).expect(
        201,
      );
      const placed = await call('post', users.manager, path, {
        name: 'Top',
        position: 0,
      }).expect(201);

      expect([first.body.position, second.body.position, placed.body.position]).toEqual([
        0, 1, 0,
      ]);
      expect(first.body).toMatchObject({ projectId, name: 'Backlog' });
      const audit = await prisma.auditEvent.findMany({
        where: { affectedRecordId: first.body.id, actionType: 'LIST_CREATED' },
      });
      expect(audit).toHaveLength(1);
    });

    it('refuses a viewer and an outsider with 403', async () => {
      const projectId = await newProject();
      await join(projectId, users.orgViewer);
      await call('post', users.orgViewer, `/projects/${projectId}/lists`, {
        name: 'A',
      }).expect(403);
      await call('post', users.outsider, `/projects/${projectId}/lists`, {
        name: 'A',
      }).expect(403);
      expect(await prisma.taskList.count({ where: { projectId } })).toBe(0);
    });

    it('answers 409 project_archived, 404 for an unknown project, 400 for bad input', async () => {
      const projectId = await newProject();
      await call('post', users.manager, `/projects/${projectId}/lists`, {
        name: '',
      }).expect(400);
      await call('post', users.manager, `/projects/${projectId}/lists`, {
        name: 'A',
        position: -1,
      }).expect(400);
      await call('post', users.admin, `/projects/${randomUUID()}/lists`, {
        name: 'A',
      }).expect(404);
      await prisma.project.update({
        where: { id: projectId },
        data: { status: 'ARCHIVED' },
      });

      const res = await call('post', users.manager, `/projects/${projectId}/lists`, {
        name: 'A',
      }).expect(409);
      expect(res.body.error).toBe('project_archived');
    });
  });

  describe('POST /projects/{id}/lists: Idempotency-Key', () => {
    const createList = (user: TestUser, projectId: string, body: object, key: string) =>
      request(app.getHttpServer())
        .post(`/api/v1/projects/${projectId}/lists`)
        .set('Authorization', `Bearer ${user.token}`)
        .set('Idempotency-Key', key)
        .send(body);
    const listEvents = (projectId: string) =>
      prisma.activityEvent.count({
        where: { entityId: projectId, eventType: 'project.list_created' },
      });
    const listAudit = (listId: string) =>
      prisma.auditEvent.count({
        where: { affectedRecordId: listId, actionType: 'LIST_CREATED' },
      });

    it('a retry returns the first list, with no second list, event or audit entry', async () => {
      const projectId = await newProject();
      const key = randomUUID();

      const first = await createList(
        users.manager,
        projectId,
        { name: 'Backlog' },
        key,
      ).expect(201);
      const second = await createList(
        users.manager,
        projectId,
        { name: 'Backlog' },
        key,
      ).expect(201);

      expect(second.body).toEqual(first.body);
      expect(await prisma.taskList.count({ where: { projectId } })).toBe(1);
      expect(await listEvents(projectId)).toBe(1);
      expect(await listAudit(first.body.id)).toBe(1);
    });

    it('the same key with other details is 409, and nothing more is written', async () => {
      const projectId = await newProject();
      const key = randomUUID();
      await createList(users.manager, projectId, { name: 'Backlog' }, key).expect(201);

      await createList(users.manager, projectId, { name: 'Sprint' }, key).expect(409);
      await createList(
        users.manager,
        projectId,
        { name: 'Backlog', position: 3 },
        key,
      ).expect(409);
      const other = await newProject();
      await createList(users.manager, other, { name: 'Backlog' }, key).expect(409);

      expect(await prisma.taskList.count({ where: { projectId } })).toBe(1);
      expect(await prisma.taskList.count({ where: { projectId: other } })).toBe(0);
      expect(await listEvents(projectId)).toBe(1);
    });

    it('without a key a retry is a second list, as before', async () => {
      const projectId = await newProject();
      const path = `/projects/${projectId}/lists`;
      await call('post', users.manager, path, { name: 'Backlog' }).expect(201);
      await call('post', users.manager, path, { name: 'Backlog' }).expect(201);
      expect(await prisma.taskList.count({ where: { projectId } })).toBe(2);
    });

    it('refuses a repeat from someone without list.create (403), and a bad key (400)', async () => {
      const projectId = await newProject();
      const key = randomUUID();
      await createList(users.manager, projectId, { name: 'Backlog' }, key).expect(201);
      await createList(users.outsider, projectId, { name: 'Backlog' }, key).expect(403);
      await createList(
        users.manager,
        projectId,
        { name: 'Backlog' },
        'k'.repeat(101),
      ).expect(400);
      expect(await prisma.taskList.count({ where: { projectId } })).toBe(1);
    });

    it('two simultaneous copies of one request both get the one list', async () => {
      const projectId = await newProject();
      const key = randomUUID();
      const results = await Promise.all([
        createList(users.manager, projectId, { name: 'Backlog' }, key),
        createList(users.manager, projectId, { name: 'Backlog' }, key),
      ]);
      expect(results.map((r) => r.status)).toEqual([201, 201]);
      expect(results[1].body).toEqual(results[0].body);
      expect(await prisma.taskList.count({ where: { projectId } })).toBe(1);
    });
  });
});
