import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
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

describe('Tasks: change reviewer (e2e)', () => {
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
        name: 'Reviewer',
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
      .patch(`/api/v1/tasks/${taskId}/reviewer`)
      .set('Authorization', `Bearer ${user.token}`);
    for (const [name, value] of Object.entries(headers)) req.set(name, value);
    return req.send(body);
  };
  const noticesOf = (userId: string, taskId: string) =>
    prisma.notification.findMany({
      where: { recipientUserId: userId, referenceId: taskId },
    });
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
      data: { name: 'Reviewer test', slug: randomUUID() },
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

  const reason = 'Handover to a new owner';
  const asPeer = () => ({ reviewerId: users.peer.id, reason });

  describe('T-04: a project admin changes the reviewer', () => {
    it.each([
      ['project admin', () => users.projectAdmin],
      ['org manager', () => users.manager],
      ['admin', () => users.admin],
    ])('lets a %s do it, with a reason', async (_n, who) => {
      const id = await makeTask();

      const res = await patch(who(), id, asPeer()).expect(200);

      expect(res.body).toMatchObject({ id, reviewerId: users.peer.id, version: 2 });
      expect((await taskRow(id)).reviewerId).toBe(users.peer.id);
    });

    it('records the event with the reason, the audit row, and notifies both reviewers', async () => {
      const id = await makeTask();

      await patch(users.projectAdmin, id, asPeer()).expect(200);

      const events = await eventsOf(id);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        orgId,
        eventType: 'task.reviewer_changed',
        actorId: users.projectAdmin.id,
        beforeJson: { reviewerId: users.manager.id, version: 1 },
        afterJson: { reviewerId: users.peer.id, version: 2 },
        metadata: { reason },
      });
      const audit = await auditOf(id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        actionType: 'TASK_REVIEWER_CHANGED',
        actorId: users.projectAdmin.id,
      });
      expect(await noticesOf(users.peer.id, id)).toEqual([
        expect.objectContaining({ category: 'REVIEW_REQUEST', referenceId: id }),
      ]);
      expect(await noticesOf(users.manager.id, id)).toEqual([
        expect.objectContaining({ category: 'PROJECT_UPDATE', referenceId: id }),
      ]);
    });

    it('does not notify the person who made the change', async () => {
      const id = await makeTask();

      await patch(users.manager, id, asPeer()).expect(200);

      expect(await noticesOf(users.manager.id, id)).toHaveLength(0);
      expect(await noticesOf(users.peer.id, id)).toHaveLength(1);
    });

    it('lets a task with no reviewer get one', async () => {
      const id = await makeTask({ reviewerId: null });

      await patch(users.projectAdmin, id, asPeer()).expect(200);

      expect((await taskRow(id)).reviewerId).toBe(users.peer.id);
    });

    it('works on a closed task, as PATCH does', async () => {
      const id = await makeTask({ status: 'Done' });

      await patch(users.projectAdmin, id, asPeer()).expect(200);
    });

    it('bumps the version so the next change needs the new one', async () => {
      const id = await makeTask();
      await patch(users.projectAdmin, id, asPeer()).expect(200);

      await patch(users.projectAdmin, id, { reviewerId: users.member.id, reason }).expect(
        409,
      );
      await patch(
        users.projectAdmin,
        id,
        { reviewerId: users.projectAdmin.id, reason },
        { 'If-Match': '"2"' },
      ).expect(200);
    });
  });

  describe('T-03: who is refused', () => {
    it('refuses a member once work has started, and changes nothing', async () => {
      const id = await makeTask({ status: 'In Progress' });

      await patch(users.member, id, asPeer()).expect(403);

      expect(await taskRow(id)).toMatchObject({
        reviewerId: users.manager.id,
        version: 1,
      });
      expect(await eventsOf(id)).toHaveLength(0);
      expect(await noticesOf(users.peer.id, id)).toHaveLength(0);
    });

    it('refuses the assignee, even on their own task, once work has started', async () => {
      const id = await makeTask({ assigneeId: users.member.id });

      await patch(users.member, id, asPeer()).expect(403);
    });

    it.each(['In Review', 'Done', 'Cancelled'])(
      'refuses a member on a task that is %s',
      async (status) => {
        const id = await makeTask({ status });

        await patch(users.peer, id, { reviewerId: users.member.id, reason }).expect(403);
      },
    );

    it.each([
      ['project viewer', () => users.projectViewer],
      ['org viewer', () => users.orgViewer],
      ['non-member', () => users.outsider],
      ['member of another project', () => users.elsewhere],
    ])('refuses a %s, even before work starts', async (_n, who) => {
      const id = await makeTask({ status: 'Not Started' });

      await patch(who(), id, asPeer()).expect(403);

      expect((await taskRow(id)).reviewerId).toBe(users.manager.id);
    });

    it('answers 401 without a token', async () => {
      const id = await makeTask();

      await request(app.getHttpServer())
        .patch(`/api/v1/tasks/${id}/reviewer`)
        .set('If-Match', '1')
        .send(asPeer())
        .expect(401);
    });

    it('answers 404 for a task that does not exist or was deleted', async () => {
      await patch(users.admin, randomUUID(), asPeer()).expect(404);
      const id = await makeTask();
      await prisma.task.update({ where: { id }, data: { deletedAt: new Date() } });
      await patch(users.admin, id, asPeer()).expect(404);
    });
  });

  describe('before work starts (temporary default, Q9)', () => {
    it('lets a member who can update the task change the reviewer', async () => {
      const id = await makeTask({ status: 'Not Started' });

      await patch(users.member, id, asPeer()).expect(200);

      expect((await taskRow(id)).reviewerId).toBe(users.peer.id);
      expect((await eventsOf(id))[0].actorId).toBe(users.member.id);
    });

    it('still needs a reason', async () => {
      const id = await makeTask({ status: 'Not Started' });

      await patch(users.member, id, { reviewerId: users.peer.id }).expect(422);
    });
  });

  describe('T-05: the reason', () => {
    it.each([
      ['missing', {}],
      ['empty', { reason: '' }],
      ['blank', { reason: '   ' }],
    ])('answers 422 when the reason is %s', async (_n, extra) => {
      const id = await makeTask();

      const res = await patch(users.projectAdmin, id, {
        reviewerId: users.peer.id,
        ...extra,
      }).expect(422);

      expect(res.body.message).toMatch(/reason/);
      expect(await taskRow(id)).toMatchObject({
        reviewerId: users.manager.id,
        version: 1,
      });
      expect(await eventsOf(id)).toHaveLength(0);
    });

    it('answers 400 for a reason longer than 1000 characters', async () => {
      const id = await makeTask();

      await patch(users.projectAdmin, id, {
        reviewerId: users.peer.id,
        reason: 'x'.repeat(1001),
      }).expect(400);
    });

    it('stores the reason trimmed', async () => {
      const id = await makeTask();

      await patch(users.projectAdmin, id, {
        reviewerId: users.peer.id,
        reason: '  because  ',
      }).expect(200);

      expect((await eventsOf(id))[0].metadata).toEqual({ reason: 'because' });
    });
  });

  describe('T-06: who the reviewer may be', () => {
    it('answers 422 when the reviewer is the assignee', async () => {
      const id = await makeTask({ assigneeId: users.member.id });

      const res = await patch(users.projectAdmin, id, {
        reviewerId: users.member.id,
        reason,
      }).expect(422);

      expect(res.body.message).toMatch(/assignee/);
      expect((await taskRow(id)).reviewerId).toBe(users.manager.id);
    });

    it.each([
      ['a user who is not in the project', () => users.outsider, /member/],
      ['a member of another project', () => users.elsewhere, /member/],
      ['a project viewer', () => users.projectViewer, /viewer/],
    ])('answers 400 for %s', async (_n, who, message) => {
      const id = await makeTask();

      const res = await patch(users.projectAdmin, id, {
        reviewerId: who().id,
        reason,
      }).expect(400);

      expect(res.body.message).toMatch(message);
      expect((await taskRow(id)).reviewerId).toBe(users.manager.id);
    });

    it('answers 400 for a user who does not exist, and for a non-UUID', async () => {
      const id = await makeTask();

      await patch(users.projectAdmin, id, { reviewerId: randomUUID(), reason }).expect(
        400,
      );
      await patch(users.projectAdmin, id, { reviewerId: 'nope', reason }).expect(400);
      await patch(users.projectAdmin, id, { reason }).expect(400);
    });

    it('answers 400 when the person is already the reviewer', async () => {
      const id = await makeTask();

      await patch(users.projectAdmin, id, {
        reviewerId: users.manager.id,
        reason,
      }).expect(400);

      expect((await taskRow(id)).version).toBe(1);
    });

    it('refuses unknown fields', async () => {
      const id = await makeTask();

      await patch(users.projectAdmin, id, { ...asPeer(), title: 'sneaky' }).expect(400);
    });
  });

  describe('If-Match', () => {
    it('answers 428 without it, 400 when malformed, 409 version_conflict when stale', async () => {
      const id = await makeTask();

      await patch(users.projectAdmin, id, asPeer(), {}).expect(428);
      await patch(users.projectAdmin, id, asPeer(), { 'If-Match': 'abc' }).expect(400);
      const stale = await patch(users.projectAdmin, id, asPeer(), {
        'If-Match': '7',
      }).expect(409);
      expect(stale.body.error).toBe('version_conflict');
      expect(await taskRow(id)).toMatchObject({
        reviewerId: users.manager.id,
        version: 1,
      });
    });

    it('accepts the quoted and weak forms', async () => {
      const first = await makeTask();
      const second = await makeTask();

      await patch(users.projectAdmin, first, asPeer(), { 'If-Match': '"1"' }).expect(200);
      await patch(users.projectAdmin, second, asPeer(), { 'If-Match': 'W/"1"' }).expect(
        200,
      );
    });

    it('lets only one of two changes made from the same version win', async () => {
      const id = await makeTask();

      const results = await Promise.all([
        patch(users.projectAdmin, id, asPeer()),
        patch(users.projectAdmin, id, { reviewerId: users.projectAdmin.id, reason }),
      ]);

      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect((await taskRow(id)).version).toBe(2);
      expect(await eventsOf(id)).toHaveLength(1);
      expect(await auditOf(id)).toHaveLength(1);
    });
  });

  describe('T-20: PATCH /tasks/{id} still refuses the reviewer', () => {
    it('answers 422 and leaves the reviewer alone', async () => {
      const id = await makeTask();

      await request(app.getHttpServer())
        .patch(`/api/v1/tasks/${id}`)
        .set('Authorization', `Bearer ${users.projectAdmin.token}`)
        .set('If-Match', '1')
        .send({ reviewerId: users.peer.id })
        .expect(422);

      expect((await taskRow(id)).reviewerId).toBe(users.manager.id);
    });
  });
});
