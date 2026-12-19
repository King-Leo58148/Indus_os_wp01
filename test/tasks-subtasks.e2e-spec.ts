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

describe('Tasks: subtasks (e2e)', () => {
  const prisma = new PrismaClient();
  const createdUserIds: string[] = [];
  let app: INestApplication;
  let orgId: string;
  let projectId: string;
  let otherProjectId: string;
  let listId: string;
  let featureType: string;
  let otherType: string;
  let statusId: Record<string, string>;
  let users: Record<
    | 'admin'
    | 'member'
    | 'peer'
    | 'manager'
    | 'projectAdmin'
    | 'projectViewer'
    | 'orgViewer'
    | 'outsider'
    | 'elsewhere',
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
        name: 'Subtasks',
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
  const addSubtask = (
    user: TestUser | null,
    parentId: string,
    body: object,
    headers: Record<string, string> = {},
  ) => send('post', user, `/tasks/${parentId}/subtasks`, body, headers);
  const subtasks = (user: TestUser | null, parentId: string, query = '') =>
    send('get', user, `/tasks/${parentId}/subtasks${query}`);

  const createTask = async () =>
    (
      await send('post', users.member, '/tasks', {
        projectId,
        listId,
        taskTypeId: featureType,
        title: 'Parent task',
      }).expect(201)
    ).body.id as string;
  const rowOf = (id: string) => prisma.task.findUniqueOrThrow({ where: { id } });
  const eventsOf = (id: string) =>
    prisma.activityEvent.findMany({ where: { entityId: id }, orderBy: { id: 'asc' } });
  const childrenOf = (id: string) =>
    prisma.task.findMany({ where: { parentTaskId: id } });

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
      data: { name: 'Subtasks test', slug: randomUUID() },
    }));
    ({ id: featureType } = await prisma.taskType.create({
      data: { orgId, code: 'feature', name: 'Feature' },
    }));
    ({ id: otherType } = await prisma.taskType.create({
      data: { orgId, code: 'release', name: 'Release' },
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
      include: { statuses: true },
    });
    statusId = Object.fromEntries(workflow.statuses.map((s) => [s.name, s.id]));
    await seedTransitionRules(prisma, workflow.id);

    [projectId, listId] = await createProject();
    [otherProjectId] = await createProject();
    users = {
      admin: await createUser('SUPER_ADMIN'),
      member: await createUser('EMPLOYEE', projectId),
      peer: await createUser('EMPLOYEE', projectId),
      manager: await createUser('MANAGER', projectId),
      projectAdmin: await createUser('EMPLOYEE', projectId, 'ADMIN'),
      projectViewer: await createUser('EMPLOYEE', projectId, 'VIEWER'),
      orgViewer: await createUser('VIEWER', projectId, 'MEMBER'),
      outsider: await createUser('EMPLOYEE'),
      elsewhere: await createUser('EMPLOYEE', otherProjectId),
    };
  });

  afterAll(async () => {
    await prisma.activityEvent.deleteMany({ where: { orgId } });
    await prisma.taskAssignment.deleteMany({ where: { task: { orgId } } });
    await prisma.task.deleteMany({ where: { orgId, parentTaskId: { not: null } } });
    await prisma.task.deleteMany({ where: { orgId } });
    await prisma.project.deleteMany({ where: { orgId } });
    await prisma.workflow.deleteMany({ where: { orgId } });
    await prisma.taskType.deleteMany({ where: { orgId } });
    await prisma.organization.delete({ where: { id: orgId } });
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    await prisma.$disconnect();
    await app?.close();
  });

  describe('POST /tasks/{id}/subtasks', () => {
    it('creates a subtask in the parent’s project and list, with the parent’s type', async () => {
      const parentId = await createTask();

      const res = await addSubtask(users.member, parentId, {
        title: 'Write tests',
      }).expect(201);

      expect(res.body).toMatchObject({
        parentTaskId: parentId,
        projectId,
        listId,
        taskTypeId: featureType,
        title: 'Write tests',
        createdBy: users.member.id,
        assigneeId: null,
        version: 1,
      });
      expect(res.body.status.category).toBe('NOT_STARTED');
      expect((await rowOf(res.body.id)).parentTaskId).toBe(parentId);
    });

    it('writes the subtask’s history, the parent’s history and the audit entry', async () => {
      const parentId = await createTask();
      const res = await addSubtask(users.member, parentId, { title: 'Audited' }).expect(
        201,
      );

      const own = await eventsOf(res.body.id);
      expect(own.map((e) => e.eventType)).toEqual(['task.created']);
      expect(own[0].actorId).toBe(users.member.id);

      const parentEvents = await eventsOf(parentId);
      expect(parentEvents.map((e) => e.eventType)).toEqual([
        'task.created',
        'task.subtask_created',
      ]);
      expect(parentEvents[1].metadata).toEqual({
        subtaskId: res.body.id,
        title: 'Audited',
      });
      expect(parentEvents[1].actorId).toBe(users.member.id);

      const audit = await prisma.auditEvent.findMany({
        where: { affectedEntity: 'tasks', affectedRecordId: res.body.id },
      });
      expect(audit.map((a) => a.actionType)).toEqual(['TASK_CREATED']);
    });

    it('takes a task type, assignee, reviewer, priority and dates from the request', async () => {
      const parentId = await createTask();

      const res = await addSubtask(users.member, parentId, {
        title: 'Full',
        description: 'Details',
        taskTypeId: otherType,
        assigneeId: users.peer.id,
        reviewerId: users.manager.id,
        priority: 'HIGH',
        startDate: '2026-12-21',
        dueDate: '2026-12-28',
      }).expect(201);

      expect(res.body).toMatchObject({
        taskTypeId: otherType,
        assigneeId: users.peer.id,
        reviewerId: users.manager.id,
        priority: 'HIGH',
        startDate: '2026-12-21',
        dueDate: '2026-12-28',
        description: 'Details',
      });
    });

    it('records the first assignee in the assignment history and tells them', async () => {
      const parentId = await createTask();
      const res = await addSubtask(users.member, parentId, {
        title: 'Assigned',
        assigneeId: users.peer.id,
      }).expect(201);

      const rows = await prisma.taskAssignment.findMany({
        where: { taskId: res.body.id },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        assigneeId: users.peer.id,
        previousAssigneeId: null,
        assignedBy: users.member.id,
        via: 'create',
      });
      const notices = await prisma.notification.findMany({
        where: { referenceEntity: 'task.assigned', referenceId: res.body.id },
      });
      expect(notices.map((n) => n.recipientUserId)).toEqual([users.peer.id]);
    });

    // TEMPORARY default, awaiting the lead: a finished parent gets no new subtasks.
    it.each(['Done', 'Cancelled'])(
      'refuses a subtask under a %s parent with 409 parent_closed, and writes nothing',
      async (status) => {
        const parentId = await createTask();
        await prisma.task.update({
          where: { id: parentId },
          data: { statusId: statusId[status] },
        });

        const res = await addSubtask(users.member, parentId, { title: 'Late' }).expect(
          409,
        );

        expect(res.body.error).toBe('parent_closed');
        expect(await childrenOf(parentId)).toHaveLength(0);
        expect((await eventsOf(parentId)).map((e) => e.eventType)).toEqual([
          'task.created',
        ]);
      },
    );

    it.each(['Not Started', 'In Progress', 'In Review', 'Awaiting Approval'])(
      'allows a subtask under a parent that is %s',
      async (status) => {
        const parentId = await createTask();
        await prisma.task.update({
          where: { id: parentId },
          data: { statusId: statusId[status] },
        });
        await addSubtask(users.member, parentId, { title: 'Fine' }).expect(201);
      },
    );

    it('allows a subtask again once the parent is reopened', async () => {
      const parentId = await createTask();
      await prisma.task.update({
        where: { id: parentId },
        data: { statusId: statusId['Done'] },
      });
      await addSubtask(users.member, parentId, { title: 'Late' }).expect(409);
      await prisma.task.update({
        where: { id: parentId },
        data: { statusId: statusId['In Progress'] },
      });
      await addSubtask(users.member, parentId, { title: 'Back' }).expect(201);
    });

    describe('permissions (task.subtask.create)', () => {
      it.each(['admin', 'manager', 'projectAdmin', 'member', 'peer'] as const)(
        'lets %s create one',
        async (who) => {
          const parentId = await createTask();
          await addSubtask(users[who], parentId, { title: `By ${who}` }).expect(201);
        },
      );

      it.each(['projectViewer', 'orgViewer', 'outsider', 'elsewhere'] as const)(
        'refuses %s (403) and writes nothing',
        async (who) => {
          const parentId = await createTask();
          await addSubtask(users[who], parentId, { title: 'No' }).expect(403);
          expect(await childrenOf(parentId)).toHaveLength(0);
          expect((await eventsOf(parentId)).map((e) => e.eventType)).toEqual([
            'task.created',
          ]);
        },
      );

      it('refuses a caller who is not signed in (401)', async () => {
        const parentId = await createTask();
        await addSubtask(null, parentId, { title: 'No' }).expect(401);
      });
    });

    describe('depth: one level only', () => {
      it('refuses a subtask of a subtask (422) and writes nothing', async () => {
        const parentId = await createTask();
        const child = (
          await addSubtask(users.member, parentId, { title: 'Child' }).expect(201)
        ).body.id;

        const res = await addSubtask(users.member, child, { title: 'Grandchild' }).expect(
          422,
        );

        expect(res.body.message).toMatch(/one level/);
        expect(await childrenOf(child)).toHaveLength(0);
        expect(await eventsOf(child)).toHaveLength(1);
      });
    });

    describe('failed requests', () => {
      it('answers 404 for an unknown parent and for a deleted one', async () => {
        await addSubtask(users.admin, randomUUID(), { title: 'No' }).expect(404);

        const parentId = await createTask();
        await send('delete', users.admin, `/tasks/${parentId}`, undefined, {
          'If-Match': '1',
        }).expect(204);
        await addSubtask(users.admin, parentId, { title: 'No' }).expect(404);
        expect(await childrenOf(parentId)).toHaveLength(0);
      });

      it('answers 400 for a parent id that is not a UUID', async () => {
        await addSubtask(users.admin, 'not-a-uuid', { title: 'No' }).expect(400);
      });

      it.each([
        ['an empty title', { title: '' }],
        ['no title', {}],
        ['a title over 200 characters', { title: 'x'.repeat(201) }],
        ['a projectId (it is the parent’s)', { title: 'T', projectId: randomUUID() }],
        ['a listId (it is the parent’s)', { title: 'T', listId: randomUUID() }],
        ['a status', { title: 'T', statusId: randomUUID() }],
        ['an unknown task type', { title: 'T', taskTypeId: randomUUID() }],
        ['a bad priority', { title: 'T', priority: 'SOON' }],
        [
          'a start date after the due date',
          { title: 'T', startDate: '2026-12-30', dueDate: '2026-12-01' },
        ],
        ['an impossible date', { title: 'T', dueDate: '2026-02-30' }],
        ['an assignee outside the project', { title: 'T', assigneeId: '__outsider__' }],
        ['a viewer as assignee', { title: 'T', assigneeId: '__viewer__' }],
      ])('answers 400 for %s and writes nothing', async (_name, raw) => {
        const parentId = await createTask();
        const body = JSON.parse(
          JSON.stringify(raw)
            .replace('__outsider__', users.outsider.id)
            .replace('__viewer__', users.projectViewer.id),
        );
        await addSubtask(users.member, parentId, body).expect(400);
        expect(await childrenOf(parentId)).toHaveLength(0);
        expect(await eventsOf(parentId)).toHaveLength(1);
      });

      it('answers 422 when the reviewer is the assignee', async () => {
        const parentId = await createTask();
        await addSubtask(users.member, parentId, {
          title: 'T',
          assigneeId: users.peer.id,
          reviewerId: users.peer.id,
        }).expect(422);
        expect(await childrenOf(parentId)).toHaveLength(0);
      });
    });

    describe('Idempotency-Key', () => {
      it('returns the first subtask again, and creates only one', async () => {
        const parentId = await createTask();
        const key = { 'Idempotency-Key': randomUUID() };

        const first = await addSubtask(
          users.member,
          parentId,
          { title: 'Once' },
          key,
        ).expect(201);
        const again = await addSubtask(
          users.member,
          parentId,
          { title: 'Once' },
          key,
        ).expect(201);

        expect(again.body).toEqual(first.body);
        expect(await childrenOf(parentId)).toHaveLength(1);
        expect(
          (await eventsOf(parentId)).filter(
            (e) => e.eventType === 'task.subtask_created',
          ),
        ).toHaveLength(1);
      });

      it('answers 409 when the key is reused with different details', async () => {
        const parentId = await createTask();
        const key = { 'Idempotency-Key': randomUUID() };
        await addSubtask(users.member, parentId, { title: 'One' }, key).expect(201);
        await addSubtask(users.member, parentId, { title: 'Two' }, key).expect(409);
        expect(await childrenOf(parentId)).toHaveLength(1);
      });

      it('keeps keys apart per parent', async () => {
        const a = await createTask();
        const b = await createTask();
        const key = { 'Idempotency-Key': randomUUID() };
        await addSubtask(users.member, a, { title: 'Same' }, key).expect(201);
        await addSubtask(users.member, b, { title: 'Same' }, key).expect(201);
        expect(await childrenOf(a)).toHaveLength(1);
        expect(await childrenOf(b)).toHaveLength(1);
      });

      it('answers 400 for a key over 100 characters', async () => {
        const parentId = await createTask();
        await addSubtask(
          users.member,
          parentId,
          { title: 'T' },
          { 'Idempotency-Key': 'k'.repeat(101) },
        ).expect(400);
      });
    });

    describe('with DELETE /tasks/{id} (open_subtasks)', () => {
      it('blocks deleting the parent while the new subtask is open', async () => {
        const parentId = await createTask();
        await addSubtask(users.member, parentId, { title: 'Open' }).expect(201);

        const res = await send('delete', users.admin, `/tasks/${parentId}`, undefined, {
          'If-Match': '1',
        }).expect(409);
        expect(res.body.error).toBe('open_subtasks');
      });

      it('lets the parent be deleted once its subtask is done', async () => {
        const parentId = await createTask();
        const child = (
          await addSubtask(users.member, parentId, { title: 'Done' }).expect(201)
        ).body.id;
        await prisma.task.update({
          where: { id: child },
          data: { statusId: statusId['Done'] },
        });

        await send('delete', users.admin, `/tasks/${parentId}`, undefined, {
          'If-Match': '1',
        }).expect(204);
      });

      it('never leaves a live subtask under a deleted parent when both race', async () => {
        for (let round = 0; round < 8; round++) {
          const parentId = await createTask();
          const [created, deleted] = await Promise.all([
            addSubtask(users.member, parentId, { title: 'Race' }),
            send('delete', users.admin, `/tasks/${parentId}`, undefined, {
              'If-Match': '1',
            }),
          ]);

          const parent = await rowOf(parentId);
          const live = await prisma.task.count({
            where: { parentTaskId: parentId, deletedAt: null },
          });
          if (parent.deletedAt) {
            // The delete won, so no live subtask may exist and the create was refused.
            expect(deleted.status).toBe(204);
            expect(created.status).toBe(404);
            expect(live).toBe(0);
          } else {
            // The create won, so the delete was refused for the open subtask.
            expect(created.status).toBe(201);
            expect(deleted.status).toBe(409);
            expect(live).toBe(1);
          }
        }
      });
    });
  });

  describe('GET /tasks/{id}/subtasks', () => {
    it('lists the live subtasks of this parent only, newest first', async () => {
      const parentId = await createTask();
      const otherParent = await createTask();
      const first = (
        await addSubtask(users.member, parentId, { title: 'First' }).expect(201)
      ).body.id;
      const second = (
        await addSubtask(users.member, parentId, { title: 'Second' }).expect(201)
      ).body.id;
      const gone = (
        await addSubtask(users.member, parentId, { title: 'Gone' }).expect(201)
      ).body.id;
      await addSubtask(users.member, otherParent, { title: 'Elsewhere' }).expect(201);
      await prisma.task.update({ where: { id: gone }, data: { deletedAt: new Date() } });

      const res = await subtasks(users.member, parentId).expect(200);

      expect(res.body.next_cursor).toBeNull();
      expect(res.body.data.map((t: { id: string }) => t.id)).toEqual([second, first]);
      expect(res.body.data[0]).toMatchObject({ parentTaskId: parentId, title: 'Second' });
    });

    it('is empty for a task with no subtasks', async () => {
      const parentId = await createTask();
      const res = await subtasks(users.member, parentId).expect(200);
      expect(res.body).toEqual({ data: [], next_cursor: null });
    });

    it('walks the pages without gaps or repeats', async () => {
      const parentId = await createTask();
      const made: string[] = [];
      for (let n = 0; n < 5; n++) {
        made.push(
          (await addSubtask(users.member, parentId, { title: `S${n}` }).expect(201)).body
            .id,
        );
      }

      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const res = await subtasks(
          users.member,
          parentId,
          `?limit=2${cursor ? `&cursor=${cursor}` : ''}`,
        ).expect(200);
        seen.push(...res.body.data.map((t: { id: string }) => t.id));
        cursor = res.body.next_cursor;
        pages++;
      } while (cursor);

      expect(pages).toBe(3);
      expect(seen).toEqual([...made].reverse());
    });

    it('refuses a cursor that belongs to another parent (400)', async () => {
      const a = await createTask();
      const b = await createTask();
      await addSubtask(users.member, a, { title: 'A1' }).expect(201);
      await addSubtask(users.member, a, { title: 'A2' }).expect(201);
      await addSubtask(users.member, b, { title: 'B1' }).expect(201);
      const fromA = (await subtasks(users.member, a, '?limit=1').expect(200)).body
        .next_cursor;

      await subtasks(users.member, b, `?cursor=${fromA}`).expect(400);
    });

    describe('permissions (task.read)', () => {
      let parentId: string;
      beforeAll(async () => {
        parentId = await createTask();
        await addSubtask(users.member, parentId, { title: 'Visible to readers' }).expect(
          201,
        );
      });

      it.each(['admin', 'manager', 'member', 'projectViewer', 'orgViewer'] as const)(
        'lets %s read them',
        async (who) => {
          const res = await subtasks(users[who], parentId).expect(200);
          expect(res.body.data).toHaveLength(1);
        },
      );

      it.each(['outsider', 'elsewhere'] as const)(
        'refuses %s, who is not in the project (403)',
        async (who) => {
          const res = await subtasks(users[who], parentId).expect(403);
          expect(JSON.stringify(res.body)).not.toContain('Visible to readers');
        },
      );

      it('refuses a caller who is not signed in (401)', async () => {
        await subtasks(null, parentId).expect(401);
      });
    });

    describe('failed requests', () => {
      it('answers 404 for an unknown parent and for a deleted one', async () => {
        await subtasks(users.admin, randomUUID()).expect(404);
        const parentId = await createTask();
        await send('delete', users.admin, `/tasks/${parentId}`, undefined, {
          'If-Match': '1',
        }).expect(204);
        await subtasks(users.admin, parentId).expect(404);
      });

      it.each(['?limit=0', '?limit=101', '?limit=abc', '?cursor=garbage'])(
        'answers 400 for %s',
        async (query) => {
          const parentId = await createTask();
          await subtasks(users.member, parentId, query).expect(400);
        },
      );
    });
  });
});
