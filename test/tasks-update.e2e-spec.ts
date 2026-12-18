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

describe('Tasks: update (e2e)', () => {
  const prisma = new PrismaClient();
  const createdUserIds: string[] = [];
  let app: INestApplication;
  let orgId: string;
  let projectId: string;
  let otherProjectId: string;
  let listId: string;
  let secondListId: string;
  let otherListId: string;
  let featureType: string;
  let releaseType: string;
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
        name: 'Update',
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

  const patch = (
    user: TestUser,
    taskId: string,
    body: object,
    headers: Record<string, string> = { 'If-Match': '1' },
  ) => {
    const req = request(app.getHttpServer())
      .patch(`/api/v1/tasks/${taskId}`)
      .set('Authorization', `Bearer ${user.token}`);
    for (const [name, value] of Object.entries(headers)) req.set(name, value);
    return req.send(body);
  };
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
      data: { name: 'Update test', slug: randomUUID() },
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
          create: DEFAULT_STATUSES.map((status, position) => ({ ...status, position })),
        },
      },
      include: { statuses: true },
    });
    statusId = Object.fromEntries(workflow.statuses.map((s) => [s.name, s.id]));
    await seedTransitionRules(prisma, workflow.id);

    [projectId, listId, secondListId] = await createProject(2);
    [otherProjectId, otherListId] = await createProject();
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

  describe('a change that is allowed', () => {
    it('T-01: lets a member edit their own assigned task, recording who, what and when', async () => {
      const id = await makeTask();

      const res = await patch(users.member, id, {
        title: '  A better title  ',
        description: 'Now with detail',
        priority: 'HIGH',
        dueDate: '2027-01-15',
      }).expect(200);

      expect(res.body).toMatchObject({
        id,
        title: 'A better title',
        description: 'Now with detail',
        priority: 'HIGH',
        dueDate: '2027-01-15',
        version: 2,
      });
      expect(await taskRow(id)).toMatchObject({
        title: 'A better title',
        priority: 'HIGH',
        version: 2,
      });
      const events = await eventsOf(id);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        orgId,
        entityType: 'task',
        eventType: 'task.updated',
        actorId: users.member.id,
        beforeJson: {
          title: 'Original title',
          description: 'Original description',
          priority: 'NORMAL',
          dueDate: null,
          version: 1,
        },
        afterJson: {
          title: 'A better title',
          description: 'Now with detail',
          priority: 'HIGH',
          dueDate: '2027-01-15',
          version: 2,
        },
      });
      const audit = await auditOf(id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        actionType: 'TASK_UPDATED',
        actorId: users.member.id,
      });
    });

    it.each(['member', 'peer', 'manager', 'projectAdmin', 'admin'] as const)(
      'lets %s edit a task, whoever created it or holds it',
      async (who) => {
        const id = await makeTask({ assigneeId: null });

        await patch(users[who], id, { title: `Edited by ${who}` }).expect(200);

        expect((await taskRow(id)).title).toBe(`Edited by ${who}`);
      },
    );

    it('keeps the status and the reviewer exactly as they were', async () => {
      const id = await makeTask({ status: 'In Review' });

      await patch(users.member, id, { title: 'Still in review' }).expect(200);

      expect(await taskRow(id)).toMatchObject({
        statusId: statusId['In Review'],
        reviewerId: users.manager.id,
      });
    });

    it('lets a done or cancelled task be edited', async () => {
      for (const status of ['Done', 'Cancelled']) {
        const id = await makeTask({ status });

        await patch(users.member, id, { description: `Edited while ${status}` }).expect(
          200,
        );
      }
    });

    it('changes nothing, and keeps the version, when the values are what they already were', async () => {
      const id = await makeTask({ dueDate: '2026-12-31' });

      const res = await patch(users.member, id, {
        title: 'Original title',
        priority: 'NORMAL',
        dueDate: '2026-12-31',
      }).expect(200);

      expect(res.body.version).toBe(1);
      expect(await eventsOf(id)).toHaveLength(0);
      expect(await auditOf(id)).toHaveLength(0);
    });
  });

  describe('T-02: who may edit', () => {
    it('refuses a member of another project with 403, and changes nothing', async () => {
      const id = await makeTask({ project: otherProjectId, list: otherListId });

      await patch(users.member, id, { title: 'Hijacked' }).expect(403);

      expect(await taskRow(id)).toMatchObject({ title: 'Original title', version: 1 });
      expect(await eventsOf(id)).toHaveLength(0);
    });

    it.each(['projectViewer', 'orgViewer', 'outsider', 'elsewhere'] as const)(
      'refuses %s with 403, and changes nothing',
      async (who) => {
        const id = await makeTask();

        await patch(users[who], id, { title: 'Nope' }).expect(403);

        expect(await taskRow(id)).toMatchObject({ title: 'Original title', version: 1 });
        expect(await eventsOf(id)).toHaveLength(0);
        expect(await auditOf(id)).toHaveLength(0);
      },
    );

    it('refuses before it looks at the body or the headers, so a non-member learns nothing', async () => {
      const id = await makeTask();

      await patch(users.outsider, id, { reviewerId: 'x' }, {}).expect(403);
      await patch(users.outsider, id, {}, { 'If-Match': 'abc' }).expect(403);
    });

    it('refuses a request without a token', async () => {
      const id = await makeTask();

      await request(app.getHttpServer())
        .patch(`/api/v1/tasks/${id}`)
        .set('If-Match', '1')
        .send({ title: 'x' })
        .expect(401);
    });

    it('answers 404 for a missing or deleted task and 400 for a bad id', async () => {
      const gone = await makeTask();
      await prisma.task.update({ where: { id: gone }, data: { deletedAt: new Date() } });

      await patch(users.admin, randomUUID(), { title: 'x' }).expect(404);
      await patch(users.admin, gone, { title: 'x' }).expect(404);
      await patch(users.admin, 'not-a-uuid', { title: 'x' }).expect(400);
    });
  });

  describe('T-20 and T-21: the reviewer and the status', () => {
    it.each([
      ['reviewerId', () => ({ reviewerId: users.peer.id })],
      ['reviewer_id', () => ({ reviewer_id: users.peer.id })],
      ['reviewerId set to null', () => ({ reviewerId: null })],
    ])('T-20: refuses %s with 422', async (_name, body) => {
      const id = await makeTask();

      const res = await patch(users.projectAdmin, id, body()).expect(422);

      expect(res.body.message).toMatch(/reviewer/);
      expect((await taskRow(id)).reviewerId).toBe(users.manager.id);
    });

    it.each([
      ['statusId', () => ({ statusId: statusId['In Review'] })],
      ['status_id', () => ({ status_id: statusId['In Review'] })],
      ['statusId set to null', () => ({ statusId: null })],
    ])('T-21: refuses %s with 422', async (_name, body) => {
      const id = await makeTask();

      const res = await patch(users.admin, id, body()).expect(422);

      expect(res.body.message).toMatch(/status/);
      expect((await taskRow(id)).statusId).toBe(statusId['In Progress']);
    });

    it('refuses the whole request, so a valid field sent beside them is not saved either', async () => {
      const id = await makeTask();

      await patch(users.admin, id, {
        title: 'Smuggled in',
        reviewerId: users.peer.id,
      }).expect(422);

      expect(await taskRow(id)).toMatchObject({ title: 'Original title', version: 1 });
      expect(await eventsOf(id)).toHaveLength(0);
    });

    it('refuses them for admins too, and even with a stale or missing If-Match', async () => {
      const id = await makeTask();

      await patch(users.admin, id, { statusId: statusId['Done'] }, {}).expect(422);
      await patch(
        users.admin,
        id,
        { reviewerId: users.peer.id },
        { 'If-Match': '99' },
      ).expect(422);
    });
  });

  describe('T-23: versions', () => {
    it('answers 428 when If-Match is missing, and changes nothing', async () => {
      const id = await makeTask();

      const res = await patch(users.member, id, { title: 'x' }, {}).expect(428);

      expect(res.body.error).toBe('precondition_required');
      expect((await taskRow(id)).version).toBe(1);
    });

    it.each(['abc', '-1', '1.5', '"1', '1 2'])(
      'answers 400 for the If-Match %s',
      async (header) => {
        const id = await makeTask();

        await patch(users.member, id, { title: 'x' }, { 'If-Match': header }).expect(400);
      },
    );

    it.each([
      ['a bare number', '1'],
      ['a quoted number', '"1"'],
      ['a weak tag', 'W/"1"'],
    ])('reads If-Match given as %s', async (_name, header) => {
      const id = await makeTask();

      await patch(users.member, id, { title: 'x' }, { 'If-Match': header }).expect(200);
    });

    it('T-23: answers 409 version_conflict for a stale version, and changes nothing', async () => {
      const id = await makeTask();
      await patch(users.member, id, { title: 'First' }).expect(200);

      const res = await patch(
        users.peer,
        id,
        { title: 'Second' },
        { 'If-Match': '1' },
      ).expect(409);

      expect(res.body.error).toBe('version_conflict');
      expect(await taskRow(id)).toMatchObject({ title: 'First', version: 2 });
      expect(await eventsOf(id)).toHaveLength(1);
    });

    it('answers 409 for a version from the future', async () => {
      const id = await makeTask();

      await patch(users.member, id, { title: 'x' }, { 'If-Match': '9' }).expect(409);
    });

    it('lets a second edit through once it has the new version', async () => {
      const id = await makeTask();
      const first = await patch(users.member, id, { title: 'First' }).expect(200);

      await patch(
        users.member,
        id,
        { title: 'Second' },
        {
          'If-Match': String(first.body.version),
        },
      ).expect(200);

      expect(await taskRow(id)).toMatchObject({ title: 'Second', version: 3 });
    });

    it('lets only one of several edits made from the same version succeed, and keeps its fields only', async () => {
      const id = await makeTask();

      const results = await Promise.all([
        patch(users.member, id, { title: 'From member' }),
        patch(users.peer, id, { description: 'From peer' }),
        patch(users.manager, id, { priority: 'URGENT' }),
        patch(users.admin, id, { dueDate: '2027-02-02' }),
      ]);

      expect(results.filter((res) => res.status === 200)).toHaveLength(1);
      expect(results.filter((res) => res.status === 409)).toHaveLength(3);
      const row = await taskRow(id);
      expect(row.version).toBe(2);
      // Exactly one of the four changes was made, and the rest are untouched.
      const changed = [
        row.title !== 'Original title',
        row.description !== 'Original description',
        row.priority !== 'NORMAL',
        row.dueDate !== null,
      ].filter(Boolean);
      expect(changed).toHaveLength(1);
      expect(await eventsOf(id)).toHaveLength(1);
    });

    it('lets only one of an edit and a status change from the same version succeed', async () => {
      const id = await makeTask({ status: 'Not Started' });

      const results = await Promise.all([
        patch(users.member, id, { title: 'Edited' }),
        request(app.getHttpServer())
          .post(`/api/v1/tasks/${id}/transitions`)
          .set('Authorization', `Bearer ${users.member.token}`)
          .set('If-Match', '1')
          .send({ statusId: statusId['In Progress'] }),
      ]);

      expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
      expect((await taskRow(id)).version).toBe(2);
    });
  });

  describe('the assignee', () => {
    it('lets the assignee be changed to a project member', async () => {
      const id = await makeTask();

      const res = await patch(users.member, id, { assigneeId: users.peer.id }).expect(
        200,
      );

      expect(res.body.assigneeId).toBe(users.peer.id);
      expect((await eventsOf(id))[0]).toMatchObject({
        beforeJson: { assigneeId: users.member.id },
        afterJson: { assigneeId: users.peer.id },
      });
    });

    it('lets the assignee be removed', async () => {
      const id = await makeTask();

      const res = await patch(users.member, id, { assigneeId: null }).expect(200);

      expect(res.body.assigneeId).toBeNull();
    });

    it.each([
      ['someone outside the project', () => users.outsider.id],
      ['someone in another project', () => users.elsewhere.id],
      ['a project viewer', () => users.projectViewer.id],
      ['an organization viewer', () => users.orgViewer.id],
      ['a user that does not exist', () => randomUUID()],
    ])('refuses %s with 400', async (_name, who) => {
      const id = await makeTask();

      await patch(users.member, id, { assigneeId: who() }).expect(400);

      expect((await taskRow(id)).assigneeId).toBe(users.member.id);
    });

    it('answers 422 when the new assignee is the reviewer', async () => {
      const id = await makeTask();

      await patch(users.member, id, { assigneeId: users.manager.id }).expect(422);

      expect((await taskRow(id)).assigneeId).toBe(users.member.id);
    });

    it('does not ask the same person to be a member again when the assignee stays', async () => {
      const id = await makeTask();
      await prisma.projectMember.deleteMany({
        where: { projectId, userId: users.member.id },
      });
      try {
        // The assignee has left the project; an edit that leaves them in place is fine.
        await patch(users.peer, id, { assigneeId: users.member.id, title: 'x' }).expect(
          200,
        );
      } finally {
        await prisma.projectMember.create({
          data: { projectId, userId: users.member.id, role: 'MEMBER' },
        });
      }
    });
  });

  describe('the list and the type', () => {
    it('moves a task to another list in the same project', async () => {
      const id = await makeTask();

      const res = await patch(users.member, id, { listId: secondListId }).expect(200);

      expect(res.body.listId).toBe(secondListId);
    });

    it.each([
      ['a list in another project', () => otherListId],
      ['a list that does not exist', () => randomUUID()],
    ])('refuses %s with 400', async (_name, target) => {
      const id = await makeTask();

      await patch(users.member, id, { listId: target() }).expect(400);

      expect((await taskRow(id)).listId).toBe(listId);
    });

    it('refuses a deleted list', async () => {
      const id = await makeTask();
      await prisma.taskList.update({
        where: { id: secondListId },
        data: { deletedAt: new Date() },
      });
      try {
        await patch(users.member, id, { listId: secondListId }).expect(400);
      } finally {
        await prisma.taskList.update({
          where: { id: secondListId },
          data: { deletedAt: null },
        });
      }
    });

    it('changes the task type to another of the organization’s', async () => {
      const id = await makeTask();

      const res = await patch(users.member, id, { taskTypeId: releaseType }).expect(200);

      expect(res.body.taskTypeId).toBe(releaseType);
    });

    it.each([
      ['an unknown type', () => ({ taskTypeId: randomUUID() })],
      ['no type at all (null)', () => ({ taskTypeId: null })],
    ])('refuses %s with 400', async (_name, body) => {
      const id = await makeTask();

      await patch(users.member, id, body()).expect(400);

      expect((await taskRow(id)).taskTypeId).toBe(featureType);
    });
  });

  describe('the fields', () => {
    it('clears the description and the dates with null', async () => {
      const id = await makeTask({ startDate: '2026-12-01', dueDate: '2026-12-31' });

      const res = await patch(users.member, id, {
        description: null,
        startDate: null,
        dueDate: null,
      }).expect(200);

      expect(res.body).toMatchObject({
        description: null,
        startDate: null,
        dueDate: null,
      });
    });

    it('turns a null priority into none', async () => {
      const id = await makeTask();

      const res = await patch(users.member, id, { priority: null }).expect(200);

      expect(res.body.priority).toBe('NONE');
    });

    it.each([
      ['an empty body', {}],
      ['a blank title', { title: '   ' }],
      ['an empty title', { title: '' }],
      ['a title over 200 characters', { title: 'x'.repeat(201) }],
      ['a null title', { title: null }],
      ['a title that is not text', { title: 7 }],
      ['a description that is not text', { description: 7 }],
      ['an unknown priority', { priority: 'whenever' }],
      ['a date in the wrong format', { dueDate: '31/12/2026' }],
      ['a date that does not exist', { dueDate: '2026-02-30' }],
      ['an assignee that is not a UUID', { assigneeId: 'nope' }],
      ['a list that is not a UUID', { listId: 'nope' }],
      ['a null list', { listId: null }],
      ['a task type that is not a UUID', { taskTypeId: 'nope' }],
    ])('rejects %s with 400', async (_name, body) => {
      const id = await makeTask();

      await patch(users.member, id, body).expect(400);

      expect(await taskRow(id)).toMatchObject({ title: 'Original title', version: 1 });
    });

    it.each([
      ['projectId', { projectId: randomUUID() }],
      ['createdBy', { createdBy: randomUUID() }],
      ['version', { version: 9 }],
      ['parentTaskId', { parentTaskId: randomUUID() }],
      ['completedAt', { completedAt: '2026-12-01T00:00:00Z' }],
      ['reopenCount', { reopenCount: 5 }],
      ['a snake_case field', { due_date: '2026-12-31' }],
    ])(
      'rejects the field %s, which cannot be changed here, with 400',
      async (_name, body) => {
        const id = await makeTask();

        await patch(users.admin, id, body).expect(400);

        expect((await taskRow(id)).version).toBe(1);
      },
    );
  });

  describe('dates', () => {
    it('refuses a start date after the due date that is stored', async () => {
      const id = await makeTask({ dueDate: '2026-12-31' });

      await patch(users.member, id, { startDate: '2027-01-01' }).expect(400);
    });

    it('refuses a due date before the start date that is stored', async () => {
      const id = await makeTask({ startDate: '2026-12-10' });

      await patch(users.member, id, { dueDate: '2026-12-01' }).expect(400);
    });

    it('refuses two dates that are in the wrong order together', async () => {
      const id = await makeTask();

      await patch(users.member, id, {
        startDate: '2027-02-01',
        dueDate: '2027-01-01',
      }).expect(400);
    });

    it('accepts dates in order, equal dates, and moving both at once', async () => {
      const id = await makeTask({ startDate: '2026-12-01', dueDate: '2026-12-02' });

      await patch(users.member, id, {
        startDate: '2027-03-01',
        dueDate: '2027-03-01',
      }).expect(200);
    });
  });

  it('describes the route in Swagger, without the refused fields', () => {
    const document = SwaggerModule.createDocument(app, new DocumentBuilder().build());

    const operation = document.paths['/api/v1/tasks/{id}'].patch!;
    expect(Object.keys(operation.responses)).toEqual(
      expect.arrayContaining(['200', '400', '403', '404', '409', '422', '428']),
    );
    expect(operation.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'If-Match', in: 'header', required: true }),
      ]),
    );
    const schemas = document.components!.schemas as Record<
      string,
      { properties: Record<string, unknown> }
    >;
    expect(Object.keys(schemas.UpdateTaskDto.properties).sort()).toEqual(
      [
        'listId',
        'title',
        'description',
        'taskTypeId',
        'assigneeId',
        'priority',
        'startDate',
        'dueDate',
      ].sort(),
    );
  });

  describe('DELETE /tasks/{id} (soft delete)', () => {
    const del = (
      user: TestUser | null,
      taskId: string,
      headers: Record<string, string> = { 'If-Match': '1' },
    ) => {
      const req = request(app.getHttpServer()).delete(`/api/v1/tasks/${taskId}`);
      if (user) req.set('Authorization', `Bearer ${user.token}`);
      for (const [name, value] of Object.entries(headers)) req.set(name, value);
      return req;
    };
    const subtask = (parentTaskId: string, status: string, deleted = false) =>
      prisma.task.create({
        data: {
          orgId,
          projectId,
          listId,
          parentTaskId,
          taskTypeId: featureType,
          statusId: statusId[status],
          title: 'Subtask',
          priority: 'NORMAL',
          createdBy: users.peer.id,
          deletedAt: deleted ? new Date() : null,
        },
      });

    it.each([
      ['project admin', () => users.projectAdmin],
      ['manager', () => users.manager],
      ['admin', () => users.admin],
    ])('lets a %s delete: 204, hidden, history and audit kept', async (_n, who) => {
      const id = await makeTask();

      await del(who(), id).expect(204);

      const row = await taskRow(id);
      expect(row.deletedAt).not.toBeNull();
      expect(row.version).toBe(2);
      const events = await prisma.activityEvent.findMany({ where: { entityId: id } });
      expect(events.map((e) => e.eventType)).toEqual(['task.deleted']);
      expect(events[0].actorId).toBe(who().id);
      const audit = await prisma.auditEvent.findMany({
        where: {
          affectedEntity: 'tasks',
          affectedRecordId: id,
          actionType: 'TASK_DELETED',
        },
      });
      expect(audit).toHaveLength(1);
      await request(app.getHttpServer())
        .get(`/api/v1/tasks/${id}`)
        .set('Authorization', `Bearer ${users.admin.token}`)
        .expect(404);
      await del(users.admin, id, { 'If-Match': '2' }).expect(404);
    });

    it.each([
      ['member, even their own assigned task', () => users.member],
      ['project viewer', () => users.projectViewer],
      ['org viewer', () => users.orgViewer],
      ['outsider', () => users.outsider],
      ['member of another project', () => users.elsewhere],
    ])('refuses a %s with 403 and changes nothing', async (_n, who) => {
      const id = await makeTask();

      await del(who(), id).expect(403);

      expect((await taskRow(id)).deletedAt).toBeNull();
    });

    it('answers 428 without If-Match, 409 for a stale one, 401, 404 and 400', async () => {
      const id = await makeTask();
      await del(users.admin, id, {}).expect(428);
      const stale = await del(users.admin, id, { 'If-Match': '7' }).expect(409);
      expect(stale.body.error).toBe('version_conflict');
      await del(null, id).expect(401);
      await del(users.admin, randomUUID()).expect(404);
      await del(users.admin, 'nope').expect(400);
      expect((await taskRow(id)).deletedAt).toBeNull();
    });

    it.each(['Not Started', 'In Progress', 'In Review', 'QA', 'Awaiting Approval'])(
      'answers 409 open_subtasks while a subtask is %s, and changes nothing',
      async (status) => {
        const id = await makeTask();
        await subtask(id, status);

        const res = await del(users.admin, id).expect(409);

        expect(res.body.error).toBe('open_subtasks');
        expect(await taskRow(id)).toMatchObject({ deletedAt: null, version: 1 });
        expect(await prisma.activityEvent.count({ where: { entityId: id } })).toBe(0);
      },
    );

    it('allows the delete once every subtask is done, cancelled or deleted', async () => {
      const id = await makeTask();
      await subtask(id, 'Done');
      await subtask(id, 'Cancelled');
      await subtask(id, 'In Progress', true);

      await del(users.admin, id).expect(204);
    });
  });
});
