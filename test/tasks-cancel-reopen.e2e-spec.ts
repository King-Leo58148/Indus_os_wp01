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

describe('Tasks: cancel and reopen (e2e)', () => {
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
    | 'creator'
    | 'assignee'
    | 'other'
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
        name: 'Cancel and reopen',
        key: randomUUID(),
        createdBy: randomUUID(),
        taskLists: { create: { name: 'Backlog' } },
      },
      include: { taskLists: true },
    });
    return [project.id, project.taskLists[0].id];
  };

  // A task already in the given status. The creator and assignee are two members.
  const makeTask = async (
    status: string,
    extra: { project?: string; list?: string; completedAt?: Date } = {},
  ) =>
    (
      await prisma.task.create({
        data: {
          orgId,
          projectId: extra.project ?? projectId,
          listId: extra.list ?? listId,
          taskTypeId: featureType,
          statusId: statusId[status],
          title: `Task in ${status}`,
          createdBy: users.creator.id,
          assigneeId: users.assignee.id,
          completedAt: extra.completedAt,
        },
      })
    ).id;

  const send = (
    action: 'cancel' | 'reopen',
    user: TestUser,
    taskId: string,
    body: object = { reason: 'A good reason' },
    headers: Record<string, string> = { 'If-Match': '1' },
  ) => {
    const req = request(app.getHttpServer())
      .post(`/api/v1/tasks/${taskId}/${action}`)
      .set('Authorization', `Bearer ${user.token}`);
    for (const [name, value] of Object.entries(headers)) req.set(name, value);
    return req.send(body);
  };
  const cancel = (
    user: TestUser,
    taskId: string,
    body?: object,
    headers?: Record<string, string>,
  ) => send('cancel', user, taskId, body, headers);
  const reopen = (
    user: TestUser,
    taskId: string,
    body?: object,
    headers?: Record<string, string>,
  ) => send('reopen', user, taskId, body, headers);
  const taskRow = (id: string) => prisma.task.findUniqueOrThrow({ where: { id } });
  const eventsOf = (id: string) =>
    prisma.activityEvent.findMany({ where: { entityId: id }, orderBy: { id: 'asc' } });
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
      data: { name: 'Cancel and reopen test', slug: randomUUID() },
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
      creator: await createUser('EMPLOYEE', projectId),
      assignee: await createUser('EMPLOYEE', projectId),
      other: await createUser('EMPLOYEE', projectId),
      manager: await createUser('MANAGER', projectId),
      projectAdmin: await createUser('EMPLOYEE', projectId, 'ADMIN'),
      projectViewer: await createUser('EMPLOYEE', projectId, 'VIEWER'),
      orgViewer: await createUser('VIEWER', projectId, 'MEMBER'),
      outsider: await createUser('EMPLOYEE'),
      elsewhere: await createUser('EMPLOYEE', otherProjectId),
    };
  });

  afterAll(async () => {
    await prisma.idempotencyKey.deleteMany({ where: { userId: { in: createdUserIds } } });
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

  describe('cancel', () => {
    it('cancels a task, keeping the time and the reason, with activity and audit', async () => {
      const id = await makeTask('In Progress');

      const res = await cancel(users.creator, id, { reason: 'Scope dropped' }).expect(
        200,
      );

      expect(res.body).toMatchObject({
        id,
        status: { name: 'Cancelled', category: 'CLOSED' },
        cancelReason: 'Scope dropped',
        completedAt: null,
        reopenCount: 0,
        version: 2,
      });
      expect(res.body.cancelledAt).toEqual(expect.any(String));
      const row = await taskRow(id);
      expect(row).toMatchObject({
        statusId: statusId['Cancelled'],
        cancelReason: 'Scope dropped',
        version: 2,
      });
      expect(row.cancelledAt).toBeInstanceOf(Date);
      const events = await eventsOf(id);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        orgId,
        eventType: 'task.cancelled',
        actorId: users.creator.id,
        beforeJson: { status: 'In Progress', version: 1 },
        afterJson: { status: 'Cancelled', version: 2 },
        metadata: { reason: 'Scope dropped' },
      });
      const audit = await auditOf(id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        actionType: 'TASK_CANCELLED',
        actorId: users.creator.id,
      });
    });

    it.each(['Not Started', 'In Progress', 'In Review', 'QA', 'Awaiting Approval'])(
      'cancels a task that is %s',
      async (from) => {
        const id = await makeTask(from);

        await cancel(users.creator, id).expect(200);

        expect((await taskRow(id)).statusId).toBe(statusId['Cancelled']);
      },
    );

    it.each(['Done', 'Cancelled'])(
      'refuses to cancel a task that is %s, with 409 and no change',
      async (from) => {
        const id = await makeTask(from);

        const res = await cancel(users.admin, id).expect(409);

        expect(res.body.error).toBe('transition_not_allowed');
        expect(await taskRow(id)).toMatchObject({ statusId: statusId[from], version: 1 });
        expect(await eventsOf(id)).toHaveLength(0);
      },
    );

    it.each([
      ['no reason', {}],
      ['an empty reason', { reason: '' }],
      ['a blank reason', { reason: '   ' }],
    ])('needs a reason: %s gives 422', async (_name, body) => {
      const id = await makeTask('In Progress');

      await cancel(users.creator, id, body).expect(422);

      expect(await taskRow(id)).toMatchObject({
        statusId: statusId['In Progress'],
        version: 1,
        cancelledAt: null,
        cancelReason: null,
      });
      expect(await eventsOf(id)).toHaveLength(0);
    });

    it.each([
      ['a reason over 1000 characters', { reason: 'x'.repeat(1001) }],
      ['a reason that is not text', { reason: 7 }],
      ['a field it does not know', { reason: 'ok', statusId: randomUUID() }],
    ])('rejects %s with 400', async (_name, body) => {
      const id = await makeTask('In Progress');

      await cancel(users.creator, id, body).expect(400);
    });
  });

  describe('condition C1: members and their own tasks', () => {
    it.each(['creator', 'assignee'] as const)(
      'lets the task’s %s cancel and reopen it',
      async (who) => {
        const id = await makeTask('In Progress');

        await cancel(users[who], id).expect(200);
        await reopen(users[who], id, undefined, { 'If-Match': '2' }).expect(200);
      },
    );

    it('refuses a member who neither created nor holds the task, for both', async () => {
      const active = await makeTask('In Progress');
      const done = await makeTask('Done', { completedAt: new Date() });

      await cancel(users.other, active).expect(403);
      await reopen(users.other, done).expect(403);

      expect(await taskRow(active)).toMatchObject({ statusId: statusId['In Progress'] });
      expect(await taskRow(done)).toMatchObject({
        statusId: statusId['Done'],
        version: 1,
      });
      expect(await eventsOf(active)).toHaveLength(0);
      expect(await eventsOf(done)).toHaveLength(0);
    });

    it.each(['manager', 'projectAdmin', 'admin'] as const)(
      'lets %s cancel and reopen a task that is not theirs',
      async (who) => {
        const id = await makeTask('In Progress');

        await cancel(users[who], id).expect(200);
        await reopen(users[who], id, undefined, { 'If-Match': '2' }).expect(200);
      },
    );

    it('refuses before it looks at the headers or the reason, so an outsider learns nothing', async () => {
      const id = await makeTask('In Progress');

      await cancel(users.other, id, {}, {}).expect(403);
      await reopen(users.other, id, {}, { 'If-Match': 'abc' }).expect(403);
    });
  });

  describe('who may act at all', () => {
    it.each(['projectViewer', 'orgViewer', 'outsider', 'elsewhere'] as const)(
      'refuses %s with 403 and changes nothing',
      async (who) => {
        const active = await makeTask('In Progress');
        const done = await makeTask('Done', { completedAt: new Date() });

        await cancel(users[who], active).expect(403);
        await reopen(users[who], done).expect(403);

        expect(await taskRow(active)).toMatchObject({ version: 1, cancelledAt: null });
        expect(await taskRow(done)).toMatchObject({ version: 1, reopenCount: 0 });
        expect(await eventsOf(active)).toHaveLength(0);
        expect(await eventsOf(done)).toHaveLength(0);
      },
    );

    it('refuses a member of another project, even a lead there', async () => {
      const id = await makeTask('In Progress');
      const lead = await createUser('EMPLOYEE', otherProjectId, 'ADMIN');
      const manager = await createUser('MANAGER', otherProjectId);

      await cancel(lead, id).expect(403);
      await cancel(manager, id).expect(403);
      expect((await taskRow(id)).version).toBe(1);
    });

    it('refuses a request without a token', async () => {
      const id = await makeTask('In Progress');

      for (const action of ['cancel', 'reopen']) {
        await request(app.getHttpServer())
          .post(`/api/v1/tasks/${id}/${action}`)
          .set('If-Match', '1')
          .send({ reason: 'x' })
          .expect(401);
      }
    });

    it('answers 404 for a missing or deleted task and 400 for a bad id', async () => {
      const gone = await makeTask('In Progress');
      await prisma.task.update({ where: { id: gone }, data: { deletedAt: new Date() } });

      for (const action of [cancel, reopen]) {
        await action(users.admin, randomUUID()).expect(404);
        await action(users.admin, gone).expect(404);
        await action(users.admin, 'not-a-uuid').expect(400);
      }
    });
  });

  describe('reopen', () => {
    it('reopens a done task into In Progress, clearing the finish time and counting it', async () => {
      const id = await makeTask('Done', {
        completedAt: new Date('2026-12-10T10:00:00Z'),
      });

      const res = await reopen(users.creator, id, { reason: 'Found a defect' }).expect(
        200,
      );

      expect(res.body).toMatchObject({
        status: { name: 'In Progress', category: 'ACTIVE' },
        completedAt: null,
        cancelledAt: null,
        cancelReason: null,
        reopenCount: 1,
        version: 2,
      });
      expect(await taskRow(id)).toMatchObject({
        statusId: statusId['In Progress'],
        completedAt: null,
        reopenCount: 1,
      });
      const events = await eventsOf(id);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        eventType: 'task.reopened',
        actorId: users.creator.id,
        beforeJson: { status: 'Done', version: 1 },
        afterJson: { status: 'In Progress', version: 2 },
        metadata: { reason: 'Found a defect' },
      });
      const audit = await auditOf(id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ actionType: 'TASK_REOPENED' });
    });

    it('reopens a cancelled task into Not Started, clearing the cancel marks', async () => {
      const id = await makeTask('In Progress');
      await cancel(users.creator, id, { reason: 'Paused' }).expect(200);

      const res = await reopen(
        users.creator,
        id,
        { reason: 'Back on' },
        { 'If-Match': '2' },
      ).expect(200);

      expect(res.body).toMatchObject({
        status: { name: 'Not Started' },
        cancelledAt: null,
        cancelReason: null,
        reopenCount: 1,
        version: 3,
      });
      expect(await taskRow(id)).toMatchObject({ cancelledAt: null, cancelReason: null });
    });

    it('counts every reopening, and the task keeps working afterwards', async () => {
      const id = await makeTask('In Progress');
      let version = 1;
      for (let round = 1; round <= 3; round++) {
        await cancel(users.creator, id, undefined, {
          'If-Match': String(version),
        }).expect(200);
        await reopen(users.creator, id, undefined, {
          'If-Match': String(version + 1),
        }).expect(200);
        version += 2;
        expect((await taskRow(id)).reopenCount).toBe(round);
      }
      // Reopened into Not Started, the task moves on as any other.
      const next = await request(app.getHttpServer())
        .post(`/api/v1/tasks/${id}/transitions`)
        .set('Authorization', `Bearer ${users.creator.token}`)
        .set('If-Match', String(version))
        .send({ statusId: statusId['In Progress'] })
        .expect(200);
      expect(next.body.status.name).toBe('In Progress');
      expect(await eventsOf(id)).toHaveLength(7);
    });

    it.each(['Not Started', 'In Progress', 'In Review', 'QA', 'Awaiting Approval'])(
      'refuses to reopen a task that is %s, with 409 and no change',
      async (from) => {
        const id = await makeTask(from);

        const res = await reopen(users.admin, id).expect(409);

        expect(res.body.error).toBe('transition_not_allowed');
        expect(await taskRow(id)).toMatchObject({
          statusId: statusId[from],
          reopenCount: 0,
        });
      },
    );

    it.each([
      ['no reason', {}],
      ['an empty reason', { reason: '' }],
      ['a blank reason', { reason: '  ' }],
    ])('needs a reason: %s gives 422', async (_name, body) => {
      const id = await makeTask('Done', { completedAt: new Date() });

      await reopen(users.creator, id, body).expect(422);

      expect(await taskRow(id)).toMatchObject({
        statusId: statusId['Done'],
        reopenCount: 0,
        version: 1,
      });
      expect(await eventsOf(id)).toHaveLength(0);
    });

    it('shows the new fields on the single-task read', async () => {
      const id = await makeTask('In Progress');
      await cancel(users.creator, id, { reason: 'Read me back' }).expect(200);

      const res = await request(app.getHttpServer())
        .get(`/api/v1/tasks/${id}`)
        .set('Authorization', `Bearer ${users.creator.token}`)
        .expect(200);

      expect(res.body).toMatchObject({
        cancelReason: 'Read me back',
        reopenCount: 0,
        completedAt: null,
      });
      expect(res.body.cancelledAt).toEqual(expect.any(String));
    });
  });

  describe('versions', () => {
    it.each(['cancel', 'reopen'] as const)(
      'answers 428 for %s without If-Match, 400 for a malformed one, and changes nothing',
      async (action) => {
        const id =
          action === 'cancel'
            ? await makeTask('In Progress')
            : await makeTask('Done', { completedAt: new Date() });

        const missing = await send(action, users.creator, id, undefined, {}).expect(428);
        expect(missing.body.error).toBe('precondition_required');
        await send(action, users.creator, id, undefined, { 'If-Match': 'abc' }).expect(
          400,
        );
        expect((await taskRow(id)).version).toBe(1);
      },
    );

    it.each(['cancel', 'reopen'] as const)(
      'answers 409 version_conflict for a stale %s, and changes nothing',
      async (action) => {
        const id =
          action === 'cancel'
            ? await makeTask('In Progress')
            : await makeTask('Done', { completedAt: new Date() });
        await prisma.task.update({ where: { id }, data: { version: 4 } });

        const res = await send(action, users.creator, id, undefined, {
          'If-Match': '1',
        }).expect(409);

        expect(res.body.error).toBe('version_conflict');
        expect(await eventsOf(id)).toHaveLength(0);
      },
    );

    it('lets only one of several simultaneous cancels succeed', async () => {
      const id = await makeTask('In Progress');

      const results = await Promise.all([
        cancel(users.creator, id),
        cancel(users.assignee, id),
        cancel(users.manager, id),
        cancel(users.admin, id),
      ]);

      expect(results.filter((res) => res.status === 200)).toHaveLength(1);
      expect(results.filter((res) => res.status === 409)).toHaveLength(3);
      expect((await taskRow(id)).version).toBe(2);
      expect(await eventsOf(id)).toHaveLength(1);
    });

    it('lets only one of a cancel and a transition from the same version succeed', async () => {
      const id = await makeTask('In Progress');

      const results = await Promise.all([
        cancel(users.creator, id),
        request(app.getHttpServer())
          .post(`/api/v1/tasks/${id}/transitions`)
          .set('Authorization', `Bearer ${users.creator.token}`)
          .set('If-Match', '1')
          .send({ statusId: statusId['In Review'] }),
      ]);

      expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
      expect((await taskRow(id)).version).toBe(2);
    });
  });

  describe('Idempotency-Key', () => {
    const headers = (version = '1') => ({
      'If-Match': version,
      'Idempotency-Key': randomUUID(),
    });

    it.each(['cancel', 'reopen'] as const)(
      'returns the first reply to a repeated %s, and acts once',
      async (action) => {
        const id =
          action === 'cancel'
            ? await makeTask('In Progress')
            : await makeTask('Done', { completedAt: new Date() });
        const sent = headers();

        const first = await send(action, users.creator, id, undefined, sent).expect(200);
        const again = await send(action, users.creator, id, undefined, sent).expect(200);

        expect(again.body).toEqual(first.body);
        expect(await eventsOf(id)).toHaveLength(1);
        expect((await taskRow(id)).version).toBe(2);
        if (action === 'reopen') expect((await taskRow(id)).reopenCount).toBe(1);
      },
    );

    it('answers 409 when the key is used with a different reason', async () => {
      const id = await makeTask('In Progress');
      const sent = headers();
      await cancel(users.creator, id, { reason: 'One' }, sent).expect(200);

      await cancel(users.creator, id, { reason: 'Two' }, sent).expect(409);
    });

    it('keeps cancel and reopen keys apart, so one key can be used for each', async () => {
      const toCancel = await makeTask('In Progress');
      const toReopen = await makeTask('Done', { completedAt: new Date() });
      const sent = headers();

      await cancel(users.creator, toCancel, undefined, sent).expect(200);
      await reopen(users.creator, toReopen, undefined, sent).expect(200);
    });

    it('lets three simultaneous copies make one change and answer all the same', async () => {
      const id = await makeTask('In Progress');
      const sent = headers();

      const results = await Promise.all([
        cancel(users.creator, id, undefined, sent),
        cancel(users.creator, id, undefined, sent),
        cancel(users.creator, id, undefined, sent),
      ]);

      expect(results.map((res) => res.status)).toEqual([200, 200, 200]);
      for (const res of results) expect(res.body).toEqual(results[0].body);
      expect(await eventsOf(id)).toHaveLength(1);
      expect((await taskRow(id)).version).toBe(2);
    });

    it('does not use up a key on a refused request', async () => {
      const id = await makeTask('In Progress');
      const sent = headers();
      await cancel(users.other, id, undefined, sent).expect(403);

      await cancel(users.creator, id, undefined, sent).expect(200);
    });
  });

  it('describes both routes in Swagger', () => {
    const document = SwaggerModule.createDocument(app, new DocumentBuilder().build());

    for (const action of ['cancel', 'reopen']) {
      const operation = document.paths[`/api/v1/tasks/{id}/${action}`].post!;
      expect(Object.keys(operation.responses)).toEqual(
        expect.arrayContaining(['200', '400', '403', '404', '409', '422', '428']),
      );
      expect(operation.parameters).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'If-Match', in: 'header', required: true }),
          expect.objectContaining({ name: 'Idempotency-Key', in: 'header' }),
        ]),
      );
    }
    const schemas = document.components!.schemas as Record<
      string,
      { properties: object }
    >;
    expect(Object.keys(schemas.TaskResponseDto.properties)).toEqual(
      expect.arrayContaining([
        'completedAt',
        'cancelledAt',
        'cancelReason',
        'reopenCount',
      ]),
    );
    expect(Object.keys(schemas.ReasonDto.properties)).toEqual(['reason']);
  });
});
