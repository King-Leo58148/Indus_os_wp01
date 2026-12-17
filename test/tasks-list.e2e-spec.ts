import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { PrismaClient, ProjectMemberRole, StatusCategory } from '@prisma/client';
import { randomUUID } from 'crypto';
import * as request from 'supertest';
import { seedAccess } from '../prisma/seed-access';
import { createTestApp } from './create-test-app';

interface TestUser {
  id: string;
  token: string;
}

interface ListedTask {
  id: string;
  title: string;
  status: { name: string };
  recentActivity?: unknown;
}

describe('Tasks: list (e2e)', () => {
  const prisma = new PrismaClient();
  // Every title carries this, so a search can pick out this suite's tasks from
  // whatever other suites left in the shared database.
  const marker = randomUUID().slice(0, 8);
  let app: INestApplication;
  let orgId: string;
  let projectA: string;
  let projectB: string;
  let projectGone: string;
  let listA: string;
  let listA2: string;
  let listB: string;
  let listGone: string;
  let featureType: string;
  let releaseType: string;
  let doingStatus: string;
  let doneStatus: string;
  let tasks: Record<
    'report' | 'plan' | 'undated' | 'other' | 'deleted' | 'inGone',
    string
  >;
  let users: Record<
    | 'admin'
    | 'member'
    | 'manager'
    | 'projectViewer'
    | 'orgViewer'
    | 'outsider'
    | 'elsewhere',
    TestUser
  >;

  const createUser = async (
    role: string,
    projects: Array<[string, ProjectMemberRole]> = [],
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
    for (const [projectId, memberRole] of projects) {
      await prisma.projectMember.create({
        data: { projectId, userId: user.id, role: memberRole },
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

  const createProject = async (name: string) => {
    const project = await prisma.project.create({
      data: {
        orgId,
        name,
        key: randomUUID(),
        createdBy: randomUUID(),
        taskLists: { create: [{ name: 'Backlog' }, { name: 'Next' }] },
      },
      include: { taskLists: { orderBy: { name: 'asc' } } },
    });
    return project;
  };

  // Each task is created a minute after the one before, so the order is certain.
  let clock = Date.parse('2026-12-01T09:00:00Z');
  const createTask = async (data: {
    title: string;
    projectId: string;
    listId: string;
    statusId?: string;
    taskTypeId?: string;
    description?: string;
    assigneeId?: string;
    reviewerId?: string;
    dueDate?: string;
    deletedAt?: Date;
  }) => {
    clock += 60_000;
    const { dueDate, ...rest } = data;
    const task = await prisma.task.create({
      data: {
        orgId,
        statusId: doingStatus,
        taskTypeId: featureType,
        createdBy: randomUUID(),
        createdAt: new Date(clock),
        dueDate: dueDate ? new Date(dueDate) : null,
        ...rest,
        title: `${data.title} ${marker}`,
      },
    });
    return task.id;
  };

  const list = (user: TestUser, query: Record<string, string | number> = {}) =>
    request(app.getHttpServer())
      .get('/api/v1/tasks')
      .query(query)
      .set('Authorization', `Bearer ${user.token}`);
  const idsOf = (body: { items: ListedTask[] }) => body.items.map((item) => item.id);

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
      data: { name: 'Tasks list test', slug: randomUUID() },
    }));
    ({ id: featureType } = await prisma.taskType.create({
      data: { orgId, code: 'feature', name: 'Feature' },
    }));
    ({ id: releaseType } = await prisma.taskType.create({
      data: { orgId, code: 'release', name: 'Release' },
    }));
    const workflow = await prisma.workflow.create({
      data: {
        orgId,
        name: 'Default',
        isDefault: true,
        statuses: {
          create: [
            { name: 'Doing', category: StatusCategory.ACTIVE, position: 1 },
            { name: 'Done', category: StatusCategory.DONE, position: 2 },
          ],
        },
      },
      include: { statuses: true },
    });
    doingStatus = workflow.statuses.find((status) => status.name === 'Doing')!.id;
    doneStatus = workflow.statuses.find((status) => status.name === 'Done')!.id;

    const a = await createProject('A');
    const b = await createProject('B');
    const gone = await createProject('Gone');
    [projectA, projectB, projectGone] = [a.id, b.id, gone.id];
    [listA, listA2] = a.taskLists.map((taskList) => taskList.id);
    listB = b.taskLists[0].id;
    listGone = gone.taskLists[0].id;

    const member: Array<[string, ProjectMemberRole]> = [
      [projectA, 'MEMBER'],
      [projectGone, 'MEMBER'],
    ];
    users = {
      admin: await createUser('SUPER_ADMIN'),
      member: await createUser('EMPLOYEE', member),
      manager: await createUser('MANAGER', [[projectA, 'MEMBER']]),
      projectViewer: await createUser('EMPLOYEE', [[projectA, 'VIEWER']]),
      orgViewer: await createUser('VIEWER', [[projectA, 'MEMBER']]),
      outsider: await createUser('EMPLOYEE'),
      elsewhere: await createUser('EMPLOYEE', [[projectB, 'MEMBER']]),
    };

    tasks = {
      report: await createTask({
        title: 'Alpha report',
        projectId: projectA,
        listId: listA,
        assigneeId: users.member.id,
        dueDate: '2026-12-01',
      }),
      plan: await createTask({
        title: 'Beta plan',
        description: String.raw`Cover 100%_sure items in C:\temp`,
        projectId: projectA,
        listId: listA2,
        statusId: doneStatus,
        taskTypeId: releaseType,
        reviewerId: users.manager.id,
        dueDate: '2026-12-31',
      }),
      undated: await createTask({
        title: 'Gamma notes',
        projectId: projectA,
        listId: listA,
      }),
      other: await createTask({
        title: 'Delta other project',
        projectId: projectB,
        listId: listB,
        dueDate: '2026-12-15',
      }),
      deleted: await createTask({
        title: 'Epsilon deleted task',
        projectId: projectA,
        listId: listA,
        deletedAt: new Date(),
      }),
      inGone: await createTask({
        title: 'Zeta in deleted project',
        projectId: projectGone,
        listId: listGone,
      }),
    };
    await prisma.project.update({
      where: { id: projectGone },
      data: { deletedAt: new Date() },
    });
  });

  afterAll(async () => {
    const ids = Object.values(users ?? {}).map((user) => user.id);
    await prisma.task.deleteMany({ where: { orgId } });
    await prisma.project.deleteMany({ where: { orgId } });
    await prisma.workflow.deleteMany({ where: { orgId } });
    await prisma.taskType.deleteMany({ where: { orgId } });
    await prisma.organization.delete({ where: { id: orgId } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.$disconnect();
    await app?.close();
  });

  describe('who sees what', () => {
    it('shows an admin every live task in every project, members or not', async () => {
      const res = await list(users.admin, { q: marker }).expect(200);

      expect(res.body.total).toBe(4);
      expect(new Set(idsOf(res.body))).toEqual(
        new Set([tasks.report, tasks.plan, tasks.undated, tasks.other]),
      );
    });

    it.each(['member', 'manager', 'projectViewer', 'orgViewer'] as const)(
      'shows %s only the tasks of their own project',
      async (who) => {
        const res = await list(users[who]).expect(200);

        expect(new Set(idsOf(res.body))).toEqual(
          new Set([tasks.report, tasks.plan, tasks.undated]),
        );
        expect(res.body).toMatchObject({ total: 3, page: 1, pageSize: 50 });
      },
    );

    it('shows a member of another project only that project’s tasks', async () => {
      const res = await list(users.elsewhere).expect(200);

      expect(idsOf(res.body)).toEqual([tasks.other]);
    });

    it('shows a non-member nothing, and says so with 200', async () => {
      const res = await list(users.outsider).expect(200);

      expect(res.body).toEqual({ items: [], total: 0, page: 1, pageSize: 50 });
    });

    it('shows a non-member nothing even when they search for the marker', async () => {
      const res = await list(users.outsider, { q: marker }).expect(200);

      expect(res.body.total).toBe(0);
    });
  });

  describe('a projectId filter', () => {
    it('narrows to that project for someone who belongs to it', async () => {
      const res = await list(users.member, { projectId: projectA }).expect(200);

      expect(res.body.total).toBe(3);
    });

    it('gives a member an empty list for a project they are not in', async () => {
      const res = await list(users.member, { projectId: projectB }).expect(200);

      expect(res.body).toMatchObject({ items: [], total: 0 });
    });

    it('gives a member of B an empty list for project A', async () => {
      const res = await list(users.elsewhere, { projectId: projectA }).expect(200);

      expect(res.body).toMatchObject({ items: [], total: 0 });
    });

    it('gives a non-member an empty list for any project', async () => {
      const res = await list(users.outsider, { projectId: projectA }).expect(200);

      expect(res.body.total).toBe(0);
    });

    it('lets an admin filter on any project', async () => {
      const res = await list(users.admin, { projectId: projectB, q: marker }).expect(200);

      expect(idsOf(res.body)).toEqual([tasks.other]);
    });

    it('gives nothing, even to an admin, for a project that does not exist', async () => {
      const res = await list(users.admin, { projectId: randomUUID() }).expect(200);

      expect(res.body.total).toBe(0);
    });
  });

  describe('deleted records', () => {
    it('leaves out a deleted task, for an admin and for a member', async () => {
      const admin = await list(users.admin, { q: marker }).expect(200);
      const member = await list(users.member).expect(200);

      expect(idsOf(admin.body)).not.toContain(tasks.deleted);
      expect(idsOf(member.body)).not.toContain(tasks.deleted);
    });

    it('leaves out the tasks of a deleted project, for an admin and for a member', async () => {
      const admin = await list(users.admin, { q: marker }).expect(200);
      const member = await list(users.member).expect(200);
      const asked = await list(users.admin, { projectId: projectGone }).expect(200);

      expect(idsOf(admin.body)).not.toContain(tasks.inGone);
      expect(idsOf(member.body)).not.toContain(tasks.inGone);
      expect(asked.body.total).toBe(0);
    });
  });

  describe('filters', () => {
    const matching = async (query: Record<string, string | number>) => {
      const res = await list(users.admin, { q: marker, ...query }).expect(200);
      return new Set(idsOf(res.body));
    };

    it('filters by list', async () => {
      expect(await matching({ listId: listA2 })).toEqual(new Set([tasks.plan]));
    });

    it('filters by assignee', async () => {
      expect(await matching({ assigneeId: users.member.id })).toEqual(
        new Set([tasks.report]),
      );
    });

    it('filters by reviewer', async () => {
      expect(await matching({ reviewerId: users.manager.id })).toEqual(
        new Set([tasks.plan]),
      );
    });

    it('filters by status', async () => {
      expect(await matching({ statusId: doneStatus })).toEqual(new Set([tasks.plan]));
    });

    it('filters by task type', async () => {
      expect(await matching({ taskTypeId: releaseType })).toEqual(new Set([tasks.plan]));
    });

    it('filters by due date, counting the day itself and never a task with no date', async () => {
      expect(await matching({ dueBefore: '2026-11-30' })).toEqual(new Set());
      expect(await matching({ dueBefore: '2026-12-01' })).toEqual(
        new Set([tasks.report]),
      );
      expect(await matching({ dueBefore: '2026-12-15' })).toEqual(
        new Set([tasks.report, tasks.other]),
      );
      expect(await matching({ dueBefore: '2027-01-01' })).toEqual(
        new Set([tasks.report, tasks.plan, tasks.other]),
      );
    });

    it('searches titles without regard to case', async () => {
      const res = await list(users.admin, { q: `GAMMA NOTES ${marker}` }).expect(200);

      expect(idsOf(res.body)).toEqual([tasks.undated]);
    });

    it('searches descriptions too', async () => {
      const res = await list(users.admin, { q: 'cover 100%_sure' }).expect(200);

      expect(idsOf(res.body)).toEqual([tasks.plan]);
    });

    it.each(['%', '_'])(
      'treats %s in a search as itself, not as a wildcard',
      async (q) => {
        const res = await list(users.admin, { q: `${q}${marker}` }).expect(200);

        expect(res.body.total).toBe(0);
      },
    );

    it('treats a backslash in a search as itself', async () => {
      // The member sees only project A, so only the one task whose description
      // holds a backslash can match.
      const res = await list(users.member, { q: '\\' }).expect(200);
      expect(idsOf(res.body)).toEqual([tasks.plan]);

      const path = await list(users.member, { q: String.raw`C:\temp` }).expect(200);
      expect(idsOf(path.body)).toEqual([tasks.plan]);
    });

    it('does not let a backslash switch off the next character', async () => {
      // Unescaped, "\<marker>" would match every title that holds the marker.
      const res = await list(users.admin, { q: `\\${marker}` }).expect(200);

      expect(res.body.total).toBe(0);
    });

    it('combines filters, and each one only narrows the result', async () => {
      expect(await matching({ listId: listA, dueBefore: '2026-12-31' })).toEqual(
        new Set([tasks.report]),
      );
      expect(await matching({ listId: listA2, assigneeId: users.member.id })).toEqual(
        new Set(),
      );
    });

    it('applies a filter inside what the caller may read', async () => {
      const res = await list(users.member, { dueBefore: '2026-12-31' }).expect(200);

      expect(new Set(idsOf(res.body))).toEqual(new Set([tasks.report, tasks.plan]));
    });
  });

  describe('paging and order', () => {
    it('lists the newest task first', async () => {
      const res = await list(users.member).expect(200);

      expect(idsOf(res.body)).toEqual([tasks.undated, tasks.plan, tasks.report]);
    });

    it('splits the list into pages that do not overlap', async () => {
      const first = await list(users.member, { page: 1, pageSize: 2 }).expect(200);
      const second = await list(users.member, { page: 2, pageSize: 2 }).expect(200);

      expect(first.body).toMatchObject({ total: 3, page: 1, pageSize: 2 });
      expect(idsOf(first.body)).toEqual([tasks.undated, tasks.plan]);
      expect(second.body).toMatchObject({ total: 3, page: 2, pageSize: 2 });
      expect(idsOf(second.body)).toEqual([tasks.report]);
    });

    it('gives an empty page past the end, with the true total', async () => {
      const res = await list(users.member, { page: 5, pageSize: 2 }).expect(200);

      expect(res.body).toEqual({ items: [], total: 3, page: 5, pageSize: 2 });
    });

    it('returns each task as the single-task read does, without activity', async () => {
      const res = await list(users.member, { q: 'Alpha' }).expect(200);

      expect(res.body.items[0]).toMatchObject({
        id: tasks.report,
        projectId: projectA,
        status: { name: 'Doing', category: 'ACTIVE' },
        assigneeId: users.member.id,
        dueDate: '2026-12-01',
        version: 1,
      });
      expect(res.body.items[0]).not.toHaveProperty('recentActivity');
    });
  });

  describe('bad requests', () => {
    it.each([
      ['a project ID that is not a UUID', { projectId: 'nope' }],
      ['a list ID that is not a UUID', { listId: 'nope' }],
      ['an assignee ID that is not a UUID', { assigneeId: 'nope' }],
      ['a reviewer ID that is not a UUID', { reviewerId: 'nope' }],
      ['a status ID that is not a UUID', { statusId: 'nope' }],
      ['a task type ID that is not a UUID', { taskTypeId: 'nope' }],
      ['a date in the wrong format', { dueBefore: '31/12/2026' }],
      ['a date that does not exist', { dueBefore: '2026-02-30' }],
      ['an empty search', { q: '' }],
      ['a blank search', { q: '   ' }],
      ['a search over 200 characters', { q: 'x'.repeat(201) }],
      ['page 0', { page: 0 }],
      ['a page that is not a number', { page: 'two' }],
      ['a page size of 0', { pageSize: 0 }],
      ['a page size over 100', { pageSize: 101 }],
      ['a parameter the list does not know', { colour: 'red' }],
      ['the snake_case form of a filter', { project_id: randomUUID() }],
    ])('rejects %s with 400', async (_name, query) => {
      await list(users.member, query).expect(400);
    });

    it('accepts a page size of exactly 100', async () => {
      await list(users.member, { pageSize: 100 }).expect(200);
    });

    it('refuses a request without a token', async () => {
      await request(app.getHttpServer()).get('/api/v1/tasks').expect(401);
    });
  });

  it('describes the route in Swagger', () => {
    const document = SwaggerModule.createDocument(app, new DocumentBuilder().build());

    const operation = document.paths['/api/v1/tasks'].get!;
    expect(operation.summary).toContain('List tasks');
    expect(Object.keys(operation.responses)).toEqual(
      expect.arrayContaining(['200', '400']),
    );
    expect(operation.parameters).toEqual(
      expect.arrayContaining(
        ['projectId', 'listId', 'assigneeId', 'reviewerId', 'statusId'].map((name) =>
          expect.objectContaining({ name, in: 'query' }),
        ),
      ),
    );
    const schemas = document.components!.schemas as Record<
      string,
      { properties: object; required?: string[] }
    >;
    expect(Object.keys(schemas.TaskPageDto.properties)).toEqual([
      'items',
      'total',
      'page',
      'pageSize',
    ]);
  });
});
