import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { PrismaClient, ProjectMemberRole } from '@prisma/client';
import { randomUUID } from 'crypto';
import * as request from 'supertest';
import { seedAccess } from '../prisma/seed-access';
import { DEFAULT_STATUSES, seedTransitionRules } from '../prisma/seed-tasks';
import { createTestApp } from './create-test-app';

// Several suites start the whole app at once, and the default 5 s hook limit is
// too short when the machine is busy.
jest.setTimeout(60_000);

interface TestUser {
  id: string;
  token: string;
}

describe('Tasks: assignments with history (e2e)', () => {
  const prisma = new PrismaClient();
  const createdUserIds: string[] = [];
  let app: INestApplication;
  let orgId: string;
  let projectId: string;
  let otherProjectId: string;
  let listId: string;
  let featureType: string;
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

  const createProject = async (lists = 1) => {
    const project = await prisma.project.create({
      data: {
        orgId,
        name: 'Assignments',
        key: randomUUID(),
        createdBy: randomUUID(),
        taskLists: {
          create: Array.from({ length: lists }, (_, n) => ({ name: `List ${n}` })),
        },
      },
      include: { taskLists: { orderBy: { name: 'asc' } } },
    });
    return [project.id, ...project.taskLists.map((list) => list.id)];
  };

  const makeTask = async (
    extra: {
      project?: string;
      list?: string;
      status?: string;
      assigneeId?: string | null;
      reviewerId?: string | null;
      startDate?: string;
      dueDate?: string;
    } = {},
  ) =>
    (
      await prisma.task.create({
        data: {
          orgId,
          projectId: extra.project ?? projectId,
          listId: extra.list ?? listId,
          taskTypeId: featureType,
          statusId: statusId[extra.status ?? 'In Progress'],
          title: 'Original title',
          description: 'Original description',
          priority: 'NORMAL',
          createdBy: users.peer.id,
          assigneeId: extra.assigneeId === undefined ? users.member.id : extra.assigneeId,
          reviewerId:
            extra.reviewerId === undefined ? users.manager.id : extra.reviewerId,
          startDate: extra.startDate ? new Date(extra.startDate) : null,
          dueDate: extra.dueDate ? new Date(extra.dueDate) : null,
        },
      })
    ).id;

  const send = (
    method: 'get' | 'post' | 'patch',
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
  const assign = (
    user: TestUser | null,
    taskId: string,
    body: object,
    headers: Record<string, string> = { 'If-Match': '1' },
  ) => send('post', user, `/tasks/${taskId}/assignments`, body, headers);
  const history = (user: TestUser | null, taskId: string, query = '') =>
    send('get', user, `/tasks/${taskId}/assignments${query}`);
  const rowsOf = (taskId: string) =>
    prisma.taskAssignment.findMany({
      where: { taskId },
      orderBy: [{ assignedAt: 'asc' }, { id: 'asc' }],
    });
  const taskRow = (id: string) => prisma.task.findUniqueOrThrow({ where: { id } });
  const eventsOf = (id: string) =>
    prisma.activityEvent.findMany({ where: { entityId: id }, orderBy: { id: 'asc' } });
  // Notices Developer 1's subscriber wrote for the task.assigned events of a task.
  const noticesOf = (taskId: string) =>
    prisma.notification.findMany({
      where: { referenceEntity: 'task.assigned', referenceId: taskId },
      orderBy: { createdAt: 'asc' },
    });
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
      data: { name: 'Assignments test', slug: randomUUID() },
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
    await prisma.task.deleteMany({ where: { orgId } });
    await prisma.project.deleteMany({ where: { orgId } });
    await prisma.workflow.deleteMany({ where: { orgId } });
    await prisma.taskType.deleteMany({ where: { orgId } });
    await prisma.organization.delete({ where: { id: orgId } });
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    await prisma.$disconnect();
    await app?.close();
  });

  const reason = 'Handover while on leave';
  const toPeer = () => ({ assigneeId: users.peer.id, reason });

  describe('POST /tasks/{id}/assignments (D2-04)', () => {
    it('reassigns, keeping actor, previous and new assignee, reason and time', async () => {
      const id = await makeTask();
      const before = await taskRow(id);

      const res = await assign(users.member, id, toPeer()).expect(201);

      expect(res.body).toMatchObject({
        taskId: id,
        previousAssigneeId: users.member.id,
        assigneeId: users.peer.id,
        assignedBy: users.member.id,
        reason,
        via: 'assignment',
      });
      expect(Date.parse(res.body.assignedAt)).not.toBeNaN();
      expect(res.body.task).toMatchObject({
        id,
        assigneeId: users.peer.id,
        version: before.version + 1,
      });
      const row = await taskRow(id);
      expect(row.assigneeId).toBe(users.peer.id);
      expect(row.version).toBe(before.version + 1);

      const rows = await rowsOf(id);
      expect(rows).toHaveLength(1);
      expect(rows[0].id).toBe(res.body.id);

      const events = await eventsOf(id);
      expect(events.map((e) => e.eventType)).toEqual(['task.assigned']);
      expect(events[0]).toMatchObject({
        actorId: users.member.id,
        beforeJson: { assigneeId: users.member.id, version: before.version },
        afterJson: { assigneeId: users.peer.id, version: before.version + 1 },
        metadata: { reason, assignmentId: res.body.id },
      });
      expect((await auditOf(id)).map((a) => a.actionType)).toEqual(['TASK_ASSIGNED']);
    });

    it('assigns a task that had no assignee (previous is null)', async () => {
      const id = await makeTask({ assigneeId: null });
      const res = await assign(users.manager, id, toPeer()).expect(201);
      expect(res.body.previousAssigneeId).toBeNull();
      expect(res.body.assigneeId).toBe(users.peer.id);
    });

    it.each([
      ['admin', () => users.admin],
      ['manager', () => users.manager],
      ['project admin', () => users.projectAdmin],
      ['member', () => users.member],
    ])('lets a %s assign (task.assign)', async (_n, who) => {
      const id = await makeTask();
      await assign(who(), id, toPeer()).expect(201);
    });

    it.each([
      ['a project viewer', () => users.projectViewer],
      ['an org viewer', () => users.orgViewer],
      ['a non-member', () => users.outsider],
      ['a member of another project', () => users.elsewhere],
    ])('refuses %s with 403, changing nothing', async (_n, who) => {
      const id = await makeTask();
      await assign(who(), id, toPeer()).expect(403);
      expect((await taskRow(id)).assigneeId).toBe(users.member.id);
      expect(await rowsOf(id)).toHaveLength(0);
    });

    it('answers 401 without a token, 404 for a missing or deleted task, 400 for a bad id', async () => {
      await assign(null, randomUUID(), toPeer()).expect(401);
      await assign(users.admin, randomUUID(), toPeer()).expect(404);
      await assign(users.admin, 'nope', toPeer()).expect(400);
      const gone = await makeTask();
      await prisma.task.update({ where: { id: gone }, data: { deletedAt: new Date() } });
      await assign(users.admin, gone, toPeer()).expect(404);
    });

    it('needs a reason (422), and refuses bad input (400)', async () => {
      const id = await makeTask();
      await assign(users.member, id, { assigneeId: users.peer.id }).expect(422);
      await assign(users.member, id, { assigneeId: users.peer.id, reason: '   ' }).expect(
        422,
      );
      await assign(users.member, id, { reason }).expect(400);
      await assign(users.member, id, { assigneeId: 'x', reason }).expect(400);
      await assign(users.member, id, { assigneeId: null, reason }).expect(400);
      await assign(users.member, id, { ...toPeer(), extra: 1 }).expect(400);
      await assign(users.member, id, { ...toPeer(), reason: 'x'.repeat(1001) }).expect(
        400,
      );
      expect(await rowsOf(id)).toHaveLength(0);
    });

    it('refuses who cannot be the assignee', async () => {
      const id = await makeTask();
      await assign(users.member, id, { assigneeId: users.manager.id, reason }).expect(
        422,
      );
      await assign(users.member, id, { assigneeId: users.member.id, reason }).expect(400);
      await assign(users.member, id, { assigneeId: users.outsider.id, reason }).expect(
        400,
      );
      await assign(users.member, id, {
        assigneeId: users.projectViewer.id,
        reason,
      }).expect(400);
      await assign(users.member, id, { assigneeId: randomUUID(), reason }).expect(400);
      expect(await rowsOf(id)).toHaveLength(0);
      expect((await taskRow(id)).version).toBe(1);
    });

    it('needs If-Match: 428 without, 409 version_conflict when stale', async () => {
      const id = await makeTask();
      await assign(users.member, id, toPeer(), {}).expect(428);
      const stale = await assign(users.member, id, toPeer(), { 'If-Match': '7' }).expect(
        409,
      );
      expect(stale.body.error).toBe('version_conflict');
      await assign(users.member, id, toPeer(), { 'If-Match': 'abc' }).expect(400);
      expect(await rowsOf(id)).toHaveLength(0);
    });

    it('lets only one of two changes from the same version win', async () => {
      const id = await makeTask();
      const results = await Promise.all([
        assign(users.member, id, toPeer()),
        assign(users.manager, id, { assigneeId: users.projectAdmin.id, reason }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await rowsOf(id)).toHaveLength(1);
    });

    it('works on a closed task, as PATCH does', async () => {
      const id = await makeTask({ status: 'Done' });
      await assign(users.member, id, toPeer()).expect(201);
    });
  });

  describe('history from task create and PATCH', () => {
    it('task create with an assignee starts the history', async () => {
      const res = await send('post', users.member, '/tasks', {
        projectId,
        listId,
        taskTypeId: featureType,
        title: 'Created with an assignee',
        assigneeId: users.peer.id,
      }).expect(201);
      const rows = await rowsOf(res.body.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        previousAssigneeId: null,
        assigneeId: users.peer.id,
        assignedBy: users.member.id,
        reason: null,
        via: 'create',
      });

      const none = await send('post', users.member, '/tasks', {
        projectId,
        listId,
        taskTypeId: featureType,
        title: 'Created without an assignee',
      }).expect(201);
      expect(await rowsOf(none.body.id)).toHaveLength(0);
    });

    it('PATCH still changes the assignee, and the change is kept without a reason', async () => {
      const id = await makeTask();
      const res = await send(
        'patch',
        users.member,
        `/tasks/${id}`,
        { assigneeId: users.peer.id },
        { 'If-Match': '1' },
      ).expect(200);
      expect(res.body.assigneeId).toBe(users.peer.id);

      await send(
        'patch',
        users.member,
        `/tasks/${id}`,
        { assigneeId: null },
        { 'If-Match': '2' },
      ).expect(200);

      const rows = await rowsOf(id);
      expect(
        rows.map((r) => [r.previousAssigneeId, r.assigneeId, r.via, r.reason]),
      ).toEqual([
        [users.member.id, users.peer.id, 'update', null],
        [users.peer.id, null, 'update', null],
      ]);
      expect((await eventsOf(id)).map((e) => e.eventType)).toEqual([
        'task.updated',
        'task.updated',
      ]);
    });

    it('PATCH of other fields, or of the same assignee, adds no history', async () => {
      const id = await makeTask();
      await send(
        'patch',
        users.member,
        `/tasks/${id}`,
        { title: 'New' },
        {
          'If-Match': '1',
        },
      ).expect(200);
      await send(
        'patch',
        users.member,
        `/tasks/${id}`,
        { assigneeId: users.member.id },
        {
          'If-Match': '2',
        },
      ).expect(200);
      expect(await rowsOf(id)).toHaveLength(0);
    });

    it('a refused PATCH writes no history', async () => {
      const id = await makeTask();
      await send(
        'patch',
        users.member,
        `/tasks/${id}`,
        { assigneeId: users.peer.id },
        {
          'If-Match': '9',
        },
      ).expect(409);
      expect(await rowsOf(id)).toHaveLength(0);
    });
  });

  describe('task.assigned event: one notice to the new assignee', () => {
    const createTask = (
      user: TestUser,
      extra: object,
      headers: Record<string, string> = {},
    ) =>
      send(
        'post',
        user,
        '/tasks',
        { projectId, listId, taskTypeId: featureType, title: 'Notify', ...extra },
        headers,
      );

    it('POST /assignments notifies the new assignee once, keyed by the history row', async () => {
      const id = await makeTask();
      const res = await assign(users.member, id, toPeer()).expect(201);

      const notices = await noticesOf(id);
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({
        recipientUserId: users.peer.id,
        category: 'TASK_ASSIGNED',
        idempotencyKey: `task.assigned:${res.body.id}`,
      });
    });

    it('task create with an assignee notifies them once; without one, nobody', async () => {
      const res = await createTask(users.member, { assigneeId: users.peer.id }).expect(
        201,
      );
      const notices = await noticesOf(res.body.id);
      expect(notices.map((n) => n.recipientUserId)).toEqual([users.peer.id]);

      const none = await createTask(users.member, {}).expect(201);
      expect(await noticesOf(none.body.id)).toHaveLength(0);
    });

    it('a create retried with the same Idempotency-Key does not notify twice', async () => {
      const headers = { 'Idempotency-Key': randomUUID() };
      const body = { assigneeId: users.peer.id };
      const first = await createTask(users.member, body, headers).expect(201);
      const again = await createTask(users.member, body, headers).expect(201);
      expect(again.body.id).toBe(first.body.id);
      expect(await noticesOf(first.body.id)).toHaveLength(1);
    });

    it('PATCH notifies each new assignee once, and nobody when the assignee is removed or kept', async () => {
      const id = await makeTask();
      const patch = (body: object, version: number) =>
        send('patch', users.member, `/tasks/${id}`, body, {
          'If-Match': String(version),
        }).expect(200);

      await patch({ assigneeId: users.peer.id }, 1);
      await patch({ title: 'Other field' }, 2);
      await patch({ assigneeId: null }, 3);
      await patch({ assigneeId: users.projectAdmin.id }, 4);

      const notices = await noticesOf(id);
      expect(notices.map((n) => n.recipientUserId)).toEqual([
        users.peer.id,
        users.projectAdmin.id,
      ]);
      const rows = await rowsOf(id);
      expect(notices.map((n) => n.idempotencyKey)).toEqual([
        `task.assigned:${rows[0].id}`,
        `task.assigned:${rows[2].id}`,
      ]);
    });

    it('a refused or lost change notifies nobody', async () => {
      const id = await makeTask();
      await assign(users.member, id, { assigneeId: users.peer.id }).expect(422);
      await assign(users.member, id, toPeer(), { 'If-Match': '7' }).expect(409);
      await assign(users.member, id, {
        assigneeId: users.projectViewer.id,
        reason,
      }).expect(400);
      await send(
        'patch',
        users.member,
        `/tasks/${id}`,
        { assigneeId: users.peer.id },
        { 'If-Match': '9' },
      ).expect(409);
      expect(await noticesOf(id)).toHaveLength(0);

      const raced = await makeTask();
      const results = await Promise.all([
        assign(users.member, raced, toPeer()),
        assign(users.manager, raced, { assigneeId: users.projectAdmin.id, reason }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await noticesOf(raced)).toHaveLength(1);
    });

    it('self-assignment still emits the event; the notice to the actor is Developer 1s choice', async () => {
      // Decision (18 Dec 2026): task.assigned is always emitted, even when the
      // assignee is the actor. Whether the subscriber then notifies the actor
      // about their own action is Developer 1's decision; today it does. If
      // Developer 1 changes that, this expectation changes with it.
      const id = await makeTask({ assigneeId: null });
      await assign(users.member, id, { assigneeId: users.member.id, reason }).expect(201);
      const notices = await noticesOf(id);
      expect(notices.map((n) => n.recipientUserId)).toEqual([users.member.id]);
    });
  });

  describe('GET /tasks/{id}/assignments', () => {
    it('lists the history newest first, in pages, to everyone who can read the task', async () => {
      const id = await makeTask();
      await assign(users.member, id, toPeer()).expect(201);
      await assign(
        users.member,
        id,
        { assigneeId: users.projectAdmin.id, reason: 'Second' },
        {
          'If-Match': '2',
        },
      ).expect(201);
      await assign(
        users.member,
        id,
        { assigneeId: users.member.id, reason: 'Back' },
        {
          'If-Match': '3',
        },
      ).expect(201);

      for (const who of [
        users.member,
        users.projectViewer,
        users.orgViewer,
        users.admin,
      ]) {
        const all = await history(who, id).expect(200);
        expect(all.body.data.map((r: { reason: string }) => r.reason)).toEqual([
          'Back',
          'Second',
          reason,
        ]);
        expect(all.body.next_cursor).toBeNull();
      }

      const first = await history(users.member, id, '?limit=2').expect(200);
      expect(first.body.data).toHaveLength(2);
      const second = await history(
        users.member,
        id,
        `?limit=2&cursor=${first.body.next_cursor}`,
      ).expect(200);
      expect(second.body.data.map((r: { reason: string }) => r.reason)).toEqual([reason]);
      expect(second.body.next_cursor).toBeNull();
    });

    it('stays readable after reassignment, by the old assignee too', async () => {
      const id = await makeTask();
      await assign(users.manager, id, toPeer()).expect(201);
      const res = await history(users.member, id).expect(200);
      expect(res.body.data[0]).toMatchObject({
        previousAssigneeId: users.member.id,
        assigneeId: users.peer.id,
      });
    });

    it('refuses non-members (403), and answers 404, 400 and 401', async () => {
      const id = await makeTask();
      await history(users.outsider, id).expect(403);
      await history(users.elsewhere, id).expect(403);
      await history(users.member, randomUUID()).expect(404);
      await history(users.member, 'nope').expect(400);
      await history(users.member, id, '?limit=0').expect(400);
      await history(users.member, id, '?cursor=bad').expect(400);
      await history(null, id).expect(401);
    });

    it('refuses a cursor from another task', async () => {
      const a = await makeTask();
      const b = await makeTask();
      const made = await assign(users.member, a, toPeer()).expect(201);
      const foreign = Buffer.from(JSON.stringify({ v: 1, id: made.body.id })).toString(
        'base64url',
      );
      await history(users.member, b, `?cursor=${foreign}`).expect(400);
    });
  });

  it('describes both routes in Swagger', () => {
    const doc = SwaggerModule.createDocument(app, new DocumentBuilder().build());
    expect(doc.paths['/api/v1/tasks/{id}/assignments']).toHaveProperty('post');
    expect(doc.paths['/api/v1/tasks/{id}/assignments']).toHaveProperty('get');
  });
});
