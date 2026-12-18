import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { PrismaClient, ProjectMemberRole, StatusCategory } from '@prisma/client';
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

describe('Tasks: create and read (e2e)', () => {
  const prisma = new PrismaClient();
  let app: INestApplication;
  let orgId: string;
  let projectId: string;
  let otherProjectId: string;
  let listId: string;
  let otherListId: string;
  let taskTypeId: string;
  let users: Record<
    | 'admin'
    | 'member'
    | 'peer'
    | 'manager'
    | 'projectViewer'
    | 'orgViewer'
    | 'outsider'
    | 'elsewhere',
    TestUser
  >;

  // A real user with a real session, so requests pass through the real guards.
  const createUser = async (
    role: string,
    project?: string,
    membership: ProjectMemberRole = 'MEMBER',
  ): Promise<TestUser> => {
    const email = `${randomUUID()}@test.local`;
    const { id: roleId } = await prisma.role.findUniqueOrThrow({
      where: { name: role },
    });
    const user = await prisma.user.create({
      data: {
        email,
        fullName: 'Test User',
        status: 'ACTIVE',
        userRoles: { create: { roleId } },
      },
    });
    const session = await prisma.session.create({
      data: {
        userId: user.id,
        refreshTokenHash: 'unused',
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    if (project) {
      await prisma.projectMember.create({
        data: { projectId: project, userId: user.id, role: membership },
      });
    }
    const token = await app.get(JwtService).signAsync({
      sub: user.id,
      email,
      sessionId: session.id,
      mfaVerified: true,
    });
    return { id: user.id, token };
  };

  const createProject = async () => {
    const project = await prisma.project.create({
      data: {
        orgId,
        name: 'Tasks',
        key: randomUUID(),
        createdBy: randomUUID(),
        taskLists: { create: { name: 'Backlog' } },
      },
      include: { taskLists: true },
    });
    return [project.id, project.taskLists[0].id];
  };

  const body = (extra: object = {}) => ({
    projectId,
    listId,
    taskTypeId,
    title: 'Write the report',
    ...extra,
  });
  const post = (user: TestUser, payload: object, key?: string) => {
    const req = request(app.getHttpServer())
      .post('/api/v1/tasks')
      .set('Authorization', `Bearer ${user.token}`);
    if (key !== undefined) req.set('Idempotency-Key', key);
    return req.send(payload);
  };
  const get = (user: TestUser, path: string) =>
    request(app.getHttpServer())
      .get(`/api/v1/tasks/${path}`)
      .set('Authorization', `Bearer ${user.token}`);
  const taskCount = () => prisma.task.count({ where: { orgId } });
  const activityOf = (entityId: string) =>
    prisma.activityEvent.findMany({ where: { entityId }, orderBy: { id: 'asc' } });
  const auditOf = (id: string) =>
    prisma.auditEvent.findMany({
      where: { affectedEntity: 'tasks', affectedRecordId: id },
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

    ({ id: orgId } = await prisma.organization.create({
      data: { name: 'Tasks test', slug: randomUUID() },
    }));
    ({ id: taskTypeId } = await prisma.taskType.create({
      data: { orgId, code: 'feature', name: 'Feature' },
    }));
    await prisma.workflow.create({
      data: {
        orgId,
        name: 'Default',
        isDefault: true,
        statuses: {
          create: [
            { name: 'Doing', category: StatusCategory.ACTIVE, position: 1 },
            {
              name: 'Not Started',
              category: StatusCategory.NOT_STARTED,
              isInitial: true,
            },
          ],
        },
      },
    });
    [projectId, listId] = await createProject();
    [otherProjectId, otherListId] = await createProject();

    users = {
      admin: await createUser('SUPER_ADMIN'),
      member: await createUser('EMPLOYEE', projectId),
      peer: await createUser('EMPLOYEE', projectId),
      manager: await createUser('MANAGER', projectId),
      projectViewer: await createUser('EMPLOYEE', projectId, 'VIEWER'),
      orgViewer: await createUser('VIEWER', projectId, 'MEMBER'),
      outsider: await createUser('EMPLOYEE'),
      elsewhere: await createUser('EMPLOYEE', otherProjectId),
    };
  });

  afterAll(async () => {
    const ids = Object.values(users ?? {}).map((user) => user.id);
    await prisma.idempotencyKey.deleteMany({ where: { userId: { in: ids } } });
    await prisma.activityEvent.deleteMany({ where: { orgId } });
    await prisma.taskAssignment.deleteMany({ where: { task: { orgId } } });
    await prisma.task.deleteMany({ where: { orgId } });
    await prisma.project.deleteMany({ where: { orgId } });
    await prisma.workflow.deleteMany({ where: { orgId } });
    await prisma.taskType.deleteMany({ where: { orgId } });
    await prisma.organization.delete({ where: { id: orgId } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.$disconnect();
    await app?.close();
  });

  describe('POST /tasks', () => {
    it('creates a task in the initial status with its activity and audit entries', async () => {
      const res = await post(
        users.member,
        body({
          assigneeId: users.peer.id,
          reviewerId: users.manager.id,
          dueDate: '2026-12-31',
        }),
      ).expect(201);

      expect(res.body).toMatchObject({
        projectId,
        listId,
        title: 'Write the report',
        status: { name: 'Not Started', category: 'NOT_STARTED' },
        priority: 'NONE',
        createdBy: users.member.id,
        assigneeId: users.peer.id,
        reviewerId: users.manager.id,
        dueDate: '2026-12-31',
        startDate: null,
        version: 1,
      });

      const activity = await activityOf(res.body.id);
      expect(activity).toHaveLength(1);
      expect(activity[0]).toMatchObject({
        orgId,
        entityType: 'task',
        eventType: 'task.created',
        actorId: users.member.id,
        afterJson: expect.objectContaining({ title: 'Write the report' }),
      });
      const audit = await auditOf(res.body.id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        actionType: 'TASK_CREATED',
        actorId: users.member.id,
        result: 'SUCCESS',
      });
    });

    it('lets an admin create without being a member', async () => {
      await post(users.admin, body()).expect(201);
    });

    it.each(['projectViewer', 'orgViewer', 'outsider', 'elsewhere'] as const)(
      'refuses %s and saves nothing',
      async (who) => {
        const before = await taskCount();

        await post(users[who], body()).expect(403);

        expect(await taskCount()).toBe(before);
      },
    );

    it('refuses a request without a token', async () => {
      await request(app.getHttpServer()).post('/api/v1/tasks').send(body()).expect(401);
    });

    it.each([
      ['no title', { title: undefined }],
      ['a blank title', { title: '   ' }],
      ['a title over 200 characters', { title: 'x'.repeat(201) }],
      ['no task type', { taskTypeId: undefined }],
      ['an unknown task type', { taskTypeId: randomUUID() }],
      ['a chosen status', { statusId: randomUUID() }],
      ['acceptance criteria', { acceptanceCriteria: ['Done'] }],
      ['an impossible date', { dueDate: '2026-02-30' }],
      ['an unknown priority', { priority: 'SOON' }],
    ])('rejects %s with 400', async (_name, extra) => {
      await post(users.member, body(extra)).expect(400);
    });

    it('rejects a list from another project', async () => {
      await post(users.member, body({ listId: otherListId })).expect(400);
    });

    it.each(['assigneeId', 'reviewerId'])(
      'rejects a %s who is not a project member',
      async (field) => {
        await post(users.member, body({ [field]: users.outsider.id })).expect(400);
      },
    );

    it.each([
      ['assigneeId', 'projectViewer'],
      ['assigneeId', 'orgViewer'],
      ['reviewerId', 'projectViewer'],
      ['reviewerId', 'orgViewer'],
    ] as const)('rejects a %s who is a %s with 400', async (field, who) => {
      const before = await taskCount();

      const res = await post(users.member, body({ [field]: users[who].id })).expect(400);

      expect(res.body.message).toBe(`${field} cannot be a viewer`);
      expect(await taskCount()).toBe(before);
    });

    it('rejects a start date later than the due date with 400', async () => {
      const before = await taskCount();

      await post(
        users.member,
        body({ startDate: '2026-03-16', dueDate: '2026-03-15' }),
      ).expect(400);

      expect(await taskCount()).toBe(before);
    });

    it('accepts a start date equal to the due date, or one date alone', async () => {
      const day = '2026-03-15';
      await post(users.member, body({ startDate: day, dueDate: day })).expect(201);
      await post(users.member, body({ startDate: day })).expect(201);
      await post(users.member, body({ dueDate: day })).expect(201);
    });

    it('rejects a reviewer who is the assignee with 422', async () => {
      const before = await taskCount();

      await post(
        users.member,
        body({ assigneeId: users.peer.id, reviewerId: users.peer.id }),
      ).expect(422);

      expect(await taskCount()).toBe(before);
    });
  });

  describe('repeated requests', () => {
    it('returns the first result and saves one of everything', async () => {
      const key = randomUUID();
      const first = await post(users.member, body(), key).expect(201);
      const before = await taskCount();

      const second = await post(users.member, body(), key).expect(201);

      expect(second.body).toEqual(first.body);
      expect(await taskCount()).toBe(before);
      expect(await activityOf(first.body.id)).toHaveLength(1);
      expect(await auditOf(first.body.id)).toHaveLength(1);
    });

    it('rejects the same key with different details with 409', async () => {
      const key = randomUUID();
      await post(users.member, body(), key).expect(201);
      const before = await taskCount();

      await post(users.member, body({ title: 'Something else' }), key).expect(409);

      expect(await taskCount()).toBe(before);
    });

    it('creates one task when two copies arrive together', async () => {
      const key = randomUUID();
      const before = await taskCount();

      const [a, b] = await Promise.all([
        post(users.member, body(), key),
        post(users.member, body(), key),
      ]);

      expect([a.status, b.status]).toEqual([201, 201]);
      expect(a.body.id).toBe(b.body.id);
      expect(await taskCount()).toBe(before + 1);
      expect(await activityOf(a.body.id)).toHaveLength(1);
    });

    it('keeps each user’s keys separate', async () => {
      const key = randomUUID();
      const mine = await post(users.member, body(), key).expect(201);

      const theirs = await post(users.peer, body(), key).expect(201);

      expect(theirs.body.id).not.toBe(mine.body.id);
    });

    it('refuses a repeat once the user has lost access', async () => {
      const leaver = await createUser('EMPLOYEE', projectId);
      users = { ...users, [`leaver-${leaver.id}`]: leaver };
      const key = randomUUID();
      await post(leaver, body(), key).expect(201);
      await prisma.projectMember.delete({
        where: { projectId_userId: { projectId, userId: leaver.id } },
      });

      await post(leaver, body(), key).expect(403);
    });

    it('does not use up a key on a refused request', async () => {
      const key = randomUUID();
      await post(users.member, body({ listId: otherListId }), key).expect(400);

      await post(users.member, body(), key).expect(201);
    });

    it('rejects a key over 100 characters', async () => {
      await post(users.member, body(), 'k'.repeat(101)).expect(400);
    });
  });

  describe('GET /tasks/:id', () => {
    let taskId: string;

    beforeAll(async () => {
      taskId = (await post(users.member, body()).expect(201)).body.id;
    });

    it.each(['admin', 'member', 'manager', 'projectViewer', 'orgViewer'] as const)(
      'lets %s read it, without activity unless asked',
      async (who) => {
        const res = await get(users[who], taskId).expect(200);

        expect(res.body.id).toBe(taskId);
        expect(res.body).not.toHaveProperty('recentActivity');
        expect(res.body).toHaveProperty('pendingApproval', null);
      },
    );

    it.each(['outsider', 'elsewhere'] as const)('refuses %s with 403', async (who) => {
      await get(users[who], taskId).expect(403);
      await get(users[who], `${taskId}?include=recentActivity`).expect(403);
    });

    it('includes only the last 5 events, newest first', async () => {
      await prisma.activityEvent.createMany({
        data: [1, 2, 3, 4, 5, 6].map((n) => ({
          orgId,
          entityType: 'task',
          entityId: taskId,
          eventType: `test.${n}`,
        })),
      });

      const res = await get(users.member, `${taskId}?include=recentActivity`).expect(200);

      expect(
        res.body.recentActivity.map((e: { eventType: string }) => e.eventType),
      ).toEqual(['test.6', 'test.5', 'test.4', 'test.3', 'test.2']);
    });

    it('answers 404 for a missing or deleted task and 400 for a bad id', async () => {
      await get(users.member, randomUUID()).expect(404);
      await get(users.member, 'not-an-id').expect(400);

      const gone = (await post(users.member, body()).expect(201)).body.id;
      await prisma.task.update({ where: { id: gone }, data: { deletedAt: new Date() } });
      await get(users.member, gone).expect(404);
    });

    it('rejects an unknown include', async () => {
      await get(users.member, `${taskId}?include=everything`).expect(400);
    });
  });

  it('describes both routes in Swagger', () => {
    const document = SwaggerModule.createDocument(app, new DocumentBuilder().build());

    const create = document.paths['/api/v1/tasks'].post!;
    expect(Object.keys(create.responses)).toEqual(
      expect.arrayContaining(['201', '400', '403', '409', '422']),
    );
    expect(create.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Idempotency-Key', in: 'header' }),
      ]),
    );
    expect(document.paths['/api/v1/tasks/{id}'].get).toBeDefined();

    const schemas = document.components!.schemas as Record<
      string,
      { properties: object; required?: string[] }
    >;
    expect(schemas.CreateTaskDto.required).toEqual(
      expect.arrayContaining(['projectId', 'listId', 'title', 'taskTypeId']),
    );
    expect(schemas.TaskResponseDto.properties).toHaveProperty('recentActivity');
  });

  it('stores every timestamp in the new tables with a time zone', async () => {
    const rows = await prisma.$queryRaw<Array<{ type: string }>>`
      SELECT data_type::text AS type
      FROM information_schema.columns
      WHERE table_schema = current_schema() AND data_type LIKE 'timestamp%'
        AND table_name IN ('tasks', 'activity_events', 'idempotency_keys')
    `;
    expect(rows).toHaveLength(7);
    expect(rows.filter((row) => row.type !== 'timestamp with time zone')).toEqual([]);
  });
});
