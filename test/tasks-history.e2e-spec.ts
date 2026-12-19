import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaClient, ProjectMemberRole } from '@prisma/client';
import { randomUUID } from 'crypto';
import * as request from 'supertest';
import { seedAccess } from '../prisma/seed-access';
import { DEFAULT_STATUSES, seedTransitionRules } from '../prisma/seed-tasks';
import { createTestApp } from './create-test-app';

jest.setTimeout(60_000);

interface TestUser {
  id: string;
  token: string;
}

describe('Tasks: history, GET /tasks/{id}/history (e2e)', () => {
  const prisma = new PrismaClient();
  const createdUserIds: string[] = [];
  let app: INestApplication;
  let orgId: string;
  let projectId: string;
  let otherProjectId: string;
  let listId: string;
  let featureType: string;
  let users: Record<
    'admin' | 'member' | 'peer' | 'projectViewer' | 'outsider' | 'elsewhere',
    TestUser
  >;

  const createUser = async (
    role: string,
    project?: string,
    membership: ProjectMemberRole = 'MEMBER',
  ): Promise<TestUser> => {
    const email = `${randomUUID()}@test.local`;
    const { id: roleId } = await prisma.role.findUniqueOrThrow({ where: { name: role } });
    const user = await prisma.user.create({
      data: {
        email,
        fullName: 'Test User',
        status: 'ACTIVE',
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
        name: 'History',
        key: randomUUID(),
        createdBy: randomUUID(),
        taskLists: { create: [{ name: 'List 0' }] },
      },
      include: { taskLists: true },
    });
    return [project.id, project.taskLists[0].id];
  };

  const send = (
    method: 'get' | 'post' | 'patch' | 'delete',
    user: TestUser | null,
    path: string,
    body?: object,
    headers: Record<string, string> = {},
  ) => {
    const req = request(app.getHttpServer())[method](`/api/v1${path}`);
    if (user) req.set('Authorization', `Bearer ${user.token}`);
    for (const [name, value] of Object.entries(headers)) req.set(name, value);
    return body ? req.send(body) : req;
  };
  const history = (user: TestUser | null, taskId: string, query = '') =>
    send('get', user, `/tasks/${taskId}/history${query}`);

  // Makes a task through the API, so its history is written by the real code.
  const createTask = async () => {
    const res = await send('post', users.member, '/tasks', {
      projectId,
      listId,
      taskTypeId: featureType,
      title: 'History task',
    }).expect(201);
    return res.body.id as string;
  };
  const patchTitle = async (taskId: string, version: number, title: string) =>
    (
      await send(
        'patch',
        users.member,
        `/tasks/${taskId}`,
        { title },
        {
          'If-Match': String(version),
        },
      ).expect(200)
    ).body;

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
      data: { name: 'History test', slug: randomUUID() },
    }));
    ({ id: featureType } = await prisma.taskType.create({
      data: { orgId, code: 'feature', name: 'Feature' },
    }));
    const workflow = await prisma.workflow.create({
      data: {
        orgId,
        name: 'Default',
        isDefault: true,
        statuses: {
          create: DEFAULT_STATUSES.map((status, position) => ({ ...status, position })),
        },
      },
    });
    await seedTransitionRules(prisma, workflow.id);

    [projectId, listId] = await createProject();
    [otherProjectId] = await createProject();
    users = {
      admin: await createUser('SUPER_ADMIN'),
      member: await createUser('EMPLOYEE', projectId),
      peer: await createUser('EMPLOYEE', projectId),
      projectViewer: await createUser('EMPLOYEE', projectId, 'VIEWER'),
      outsider: await createUser('EMPLOYEE'),
      elsewhere: await createUser('EMPLOYEE', otherProjectId),
    };
  });

  afterAll(async () => {
    await prisma.activityEvent.deleteMany({ where: { orgId } });
    await prisma.taskAssignment.deleteMany({ where: { task: { orgId } } });
    await prisma.task.deleteMany({ where: { orgId } });
    await prisma.project.deleteMany({ where: { orgId } });
    await prisma.workflow.deleteMany({ where: { orgId } });
    await prisma.taskType.deleteMany({ where: { orgId } });
    await prisma.organization.delete({ where: { id: orgId } });
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    await prisma.$disconnect();
    await app?.close();
  });

  describe('what it returns', () => {
    it('lists every event of the task, newest first, with who, what and when', async () => {
      const taskId = await createTask();
      const updated = await patchTitle(taskId, 1, 'Renamed');
      await send(
        'post',
        users.member,
        `/tasks/${taskId}/assignments`,
        { assigneeId: users.peer.id, reason: 'Handover' },
        { 'If-Match': String(updated.version) },
      ).expect(201);

      const res = await history(users.member, taskId).expect(200);

      expect(res.body.next_cursor).toBeNull();
      expect(res.body.data.map((e: { eventType: string }) => e.eventType)).toEqual([
        'task.assigned',
        'task.updated',
        'task.created',
      ]);
      const ids = res.body.data.map((e: { id: number }) => e.id);
      expect(ids).toEqual([...ids].sort((a, b) => b - a));
      const rename = res.body.data[1];
      expect(rename.actorId).toBe(users.member.id);
      expect(rename.before).toMatchObject({ title: 'History task' });
      expect(rename.after).toMatchObject({ title: 'Renamed' });
      expect(new Date(rename.createdAt).getTime()).not.toBeNaN();
    });

    it('matches the database and holds only this task’s events', async () => {
      const taskId = await createTask();
      const other = await createTask();
      await patchTitle(other, 1, 'Not this one');

      const res = await history(users.member, taskId).expect(200);

      const rows = await prisma.activityEvent.findMany({
        where: { entityType: 'task', entityId: taskId },
        orderBy: { id: 'desc' },
      });
      expect(res.body.data.map((e: { id: number }) => e.id)).toEqual(
        rows.map((r) => Number(r.id)),
      );
    });

    it('starts with the same events as ?include=recentActivity, which stops at 5', async () => {
      const taskId = await createTask();
      let version = 1;
      for (let n = 0; n < 6; n++) {
        version = (await patchTitle(taskId, version, `Title ${n}`)).version;
      }

      const full = await history(users.member, taskId).expect(200);
      const recent = await send(
        'get',
        users.member,
        `/tasks/${taskId}?include=recentActivity`,
      ).expect(200);

      expect(full.body.data).toHaveLength(7);
      expect(recent.body.recentActivity).toHaveLength(5);
      expect(recent.body.recentActivity).toEqual(full.body.data.slice(0, 5));
    });

    it('returns an empty page for a task with no events', async () => {
      const { id } = await prisma.task.create({
        data: {
          orgId,
          projectId,
          listId,
          taskTypeId: featureType,
          statusId: (
            await prisma.status.findFirstOrThrow({
              where: { isInitial: true, workflow: { orgId } },
            })
          ).id,
          title: 'No events',
          createdBy: users.member.id,
        },
      });
      const res = await history(users.member, id).expect(200);
      expect(res.body).toEqual({ data: [], next_cursor: null });
    });
  });

  describe('paging', () => {
    it('walks the whole history in pages without gaps or repeats', async () => {
      const taskId = await createTask();
      let version = 1;
      for (let n = 0; n < 4; n++) {
        version = (await patchTitle(taskId, version, `Title ${n}`)).version;
      }
      const all = (await history(users.member, taskId).expect(200)).body.data;
      expect(all).toHaveLength(5);

      const seen: number[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const res = await history(
          users.member,
          taskId,
          `?limit=2${cursor ? `&cursor=${cursor}` : ''}`,
        ).expect(200);
        seen.push(...res.body.data.map((e: { id: number }) => e.id));
        cursor = res.body.next_cursor;
        pages++;
      } while (cursor);

      expect(pages).toBe(3);
      expect(seen).toEqual(all.map((e: { id: number }) => e.id));
    });

    it('gives no next cursor when the last page is exactly full', async () => {
      const taskId = await createTask();
      await patchTitle(taskId, 1, 'Two events');
      const res = await history(users.member, taskId, '?limit=2').expect(200);
      expect(res.body.data).toHaveLength(2);
      expect(res.body.next_cursor).toBeNull();
    });

    it('cannot reach another task’s events with a cursor taken from it', async () => {
      const a = await createTask();
      const b = await createTask();
      let version = 1;
      for (let n = 0; n < 3; n++) {
        version = (await patchTitle(b, version, `B ${n}`)).version;
      }
      const fromB = (await history(users.member, b, '?limit=1').expect(200)).body
        .next_cursor;

      const res = await history(users.member, a, `?cursor=${fromB}`).expect(200);

      for (const event of res.body.data) {
        const row = await prisma.activityEvent.findUniqueOrThrow({
          where: { id: BigInt(event.id) },
        });
        expect(row.entityId).toBe(a);
      }
    });
  });

  describe('who may read it (activity.read.task)', () => {
    let taskId: string;
    beforeAll(async () => {
      taskId = await createTask();
    });

    it.each(['admin', 'member', 'peer', 'projectViewer'] as const)(
      'lets %s read it',
      async (who) => {
        await history(users[who], taskId).expect(200);
      },
    );

    it.each(['outsider', 'elsewhere'] as const)(
      'refuses %s, who is not in the project (403)',
      async (who) => {
        const res = await history(users[who], taskId).expect(403);
        expect(JSON.stringify(res.body)).not.toContain('History task');
      },
    );

    it('refuses a caller who is not signed in (401)', async () => {
      await history(null, taskId).expect(401);
    });
  });

  describe('failed requests', () => {
    it('answers 404 for an unknown task and for a deleted one', async () => {
      await history(users.admin, randomUUID()).expect(404);

      const taskId = await createTask();
      await send('delete', users.admin, `/tasks/${taskId}`, undefined, {
        'If-Match': '1',
      }).expect(204);
      await history(users.admin, taskId).expect(404);
    });

    it('answers 400 for a task id that is not a UUID', async () => {
      await history(users.admin, 'not-a-uuid').expect(400);
    });

    it.each(['?limit=0', '?limit=101', '?limit=abc', '?cursor=garbage'])(
      'answers 400 for %s',
      async (query) => {
        const taskId = await createTask();
        await history(users.member, taskId, query).expect(400);
      },
    );
  });
});
