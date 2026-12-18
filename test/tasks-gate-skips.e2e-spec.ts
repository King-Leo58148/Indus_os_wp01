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

describe('Tasks: gate skips (e2e)', () => {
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
    | 'manager2'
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
        name: 'Approvals',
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
    method: 'get' | 'post',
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
      data: { name: 'Gate skips test', slug: randomUUID() },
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
      manager2: await createUser('MANAGER', projectId),
      projectAdmin: await createUser('EMPLOYEE', projectId, 'ADMIN'),
      projectViewer: await createUser('EMPLOYEE', projectId, 'VIEWER'),
      orgViewer: await createUser('VIEWER', projectId, 'MEMBER'),
      outsider: await createUser('EMPLOYEE'),
      elsewhere: await createUser('EMPLOYEE', otherProjectId),
    };
  });

  afterAll(async () => {
    await prisma.idempotencyKey.deleteMany({ where: { userId: { in: createdUserIds } } });
    await prisma.taskApprovalDecision.deleteMany({
      where: { approval: { task: { orgId } } },
    });
    await prisma.taskApprovalRequest.deleteMany({ where: { task: { orgId } } });
    await prisma.reviewComment.deleteMany({ where: { review: { task: { orgId } } } });
    await prisma.review.deleteMany({ where: { task: { orgId } } });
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

  const FUTURE = () => new Date(Date.now() + 7 * 86_400_000).toISOString();
  const skip = (user: TestUser | null, taskId: string, payload: object) =>
    send('post', user, `/tasks/${taskId}/gate-skips`, payload);
  const qa = { gate: 'QA', reason: 'Hotfix: QA after release' };
  // Assignee member, reviewer peer: the approver can then be manager2.
  const inReview = (status = 'In Review') =>
    makeTask({ status, assigneeId: users.member.id, reviewerId: users.peer.id });
  const review = (taskId: string, reviewType: 'QA' | 'TECHNICAL', status = 'PASSED') =>
    prisma.review.create({
      data: {
        taskId,
        reviewType,
        reviewerId: users.peer.id,
        status: status as never,
        createdBy: users.manager.id,
      },
    });
  const taskState = async (id: string) => {
    const row = await prisma.task.findUniqueOrThrow({
      where: { id },
      include: { status: true },
    });
    return { status: row.status.name, version: row.version };
  };
  const skipEvents = (taskId: string) =>
    prisma.activityEvent.findMany({
      where: { entityId: taskId, eventType: 'task.gate_skipped' },
    });
  // Completes a technical review on the task, handing it to manager2.
  const handOff = async (taskId: string) => {
    const created = await send('post', users.manager, `/tasks/${taskId}/reviews`, {
      reviewType: 'TECHNICAL',
      reviewerId: users.peer.id,
    }).expect(201);
    return send('post', users.peer, `/reviews/${created.body.id}/complete`, {
      status: 'PASSED',
      summary: 'ok',
      approverId: users.manager2.id,
      approvalDueAt: FUTURE(),
    });
  };
  const toDone = (taskId: string, version: number) =>
    send(
      'post',
      users.admin,
      `/tasks/${taskId}/transitions`,
      { statusId: statusId['Done'] },
      { 'If-Match': String(version) },
    );

  describe('POST /tasks/{id}/gate-skips: who may (matrix T-17, T-18)', () => {
    it('T-18: a project admin skips a gate: 201, activity, audit, notices; the task does not move', async () => {
      const id = await inReview();
      const before = await taskState(id);

      const res = await skip(users.projectAdmin, id, qa).expect(201);

      expect(res.body).toMatchObject({
        taskId: id,
        gate: 'QA',
        reason: 'Hotfix: QA after release',
        skippedBy: users.projectAdmin.id,
      });
      expect(await taskState(id)).toEqual(before);
      const [event] = await skipEvents(id);
      expect(event.id.toString()).toBe(res.body.id);
      expect(event.metadata).toMatchObject({
        gate: 'QA',
        reason: 'Hotfix: QA after release',
      });
      const audit = await prisma.auditEvent.findMany({
        where: {
          affectedEntity: 'tasks',
          affectedRecordId: id,
          actionType: 'GATE_SKIPPED',
        },
      });
      expect(audit).toHaveLength(1);
      const notices = await prisma.notification.findMany({ where: { referenceId: id } });
      expect(notices.map((n) => n.recipientUserId).sort()).toEqual(
        [users.member.id, users.peer.id].sort(),
      );
    });

    it.each([
      ['manager', () => users.manager],
      ['admin', () => users.admin],
    ])('lets a %s skip a gate', async (_n, who) => {
      await skip(who(), await inReview(), qa).expect(201);
    });

    it.each([
      ['T-17 member', () => users.member],
      ['project viewer', () => users.projectViewer],
      ['org viewer', () => users.orgViewer],
      ['outsider', () => users.outsider],
      ['member of another project', () => users.elsewhere],
    ])('refuses a %s with 403 and records nothing', async (_n, who) => {
      const id = await inReview();
      await skip(who(), id, qa).expect(403);
      expect(await skipEvents(id)).toHaveLength(0);
    });

    it('answers 401 without a token, 404 for an unknown task, 400 for a bad id', async () => {
      await skip(null, await inReview(), qa).expect(401);
      await skip(users.admin, randomUUID(), qa).expect(404);
      await skip(users.admin, 'nope', qa).expect(400);
    });
  });

  describe('POST /tasks/{id}/gate-skips: input and state', () => {
    it.each([undefined, '', '   '])(
      'answers 422 without a reason (%p)',
      async (reason) => {
        const id = await inReview();
        await skip(users.admin, id, { gate: 'QA', reason }).expect(422);
        expect(await skipEvents(id)).toHaveLength(0);
      },
    );

    it('answers 400 for an unknown gate, unknown fields and an overlong reason', async () => {
      const id = await inReview();
      await skip(users.admin, id, { gate: 'DESIGN', reason: 'x' }).expect(400);
      await skip(users.admin, id, { ...qa, status: 'Done' }).expect(400);
      await skip(users.admin, id, { gate: 'QA', reason: 'x'.repeat(1001) }).expect(400);
    });

    it('answers 409 gate_not_required for QA on a plain Task', async () => {
      const { id: plainType } = await prisma.taskType.upsert({
        where: { orgId_code: { orgId, code: 'task' } },
        update: {},
        create: { orgId, code: 'task', name: 'Task' },
      });
      const id = await inReview();
      await prisma.task.update({ where: { id }, data: { taskTypeId: plainType } });

      const res = await skip(users.admin, id, qa).expect(409);
      expect(res.body.error).toBe('gate_not_required');
    });

    it.each(['Done', 'Cancelled'])(
      'answers 409 task_closed for a task in %s',
      async (status) => {
        const res = await skip(users.admin, await inReview(status), qa).expect(409);
        expect(res.body.error).toBe('task_closed');
      },
    );

    it('answers 409 approval_pending when skipping approval with a request pending', async () => {
      const id = await inReview();
      await prisma.taskApprovalRequest.create({
        data: { taskId: id, requestedBy: users.member.id, approverId: users.manager2.id },
      });

      const res = await skip(users.admin, id, { gate: 'APPROVAL', reason: 'x' }).expect(
        409,
      );
      expect(res.body.error).toBe('approval_pending');
      expect(await skipEvents(id)).toHaveLength(0);
    });

    it('exposes no way to change or delete a skip', async () => {
      const id = await inReview();
      const res = await skip(users.admin, id, qa).expect(201);
      for (const method of ['patch', 'put', 'delete'] as const) {
        for (const p of [
          `/tasks/${id}/gate-skips/${res.body.id}`,
          `/tasks/${id}/gate-skips`,
        ]) {
          const r = await request(app.getHttpServer())
            [method](`/api/v1${p}`)
            .set('Authorization', `Bearer ${users.admin.token}`);
          expect([404, 405]).toContain(r.status);
        }
      }
      expect(await skipEvents(id)).toHaveLength(1);
    });
  });

  describe('what a skip does to the gates', () => {
    it('a QA skip lets the hand-off through without a QA review', async () => {
      const id = await inReview();
      expect((await handOff(id)).body.error).toBe('qa_required');

      await skip(users.projectAdmin, id, qa).expect(201);

      expect((await handOff(id)).status).toBe(200);
      expect((await taskState(id)).status).toBe('Awaiting Approval');
    });

    it('a newer failed QA review outweighs an older QA skip', async () => {
      const id = await inReview();
      await skip(users.projectAdmin, id, qa).expect(201);
      await new Promise((resolve) => setTimeout(resolve, 20));
      await review(id, 'QA', 'FAILED');

      const res = await handOff(id);

      expect([res.status, res.body.error]).toEqual([409, 'qa_required']);
      expect((await taskState(id)).status).toBe('In Review');
    });

    it('an approval skip lets a task complete from review once QA and review passed', async () => {
      const id = await inReview();
      await review(id, 'TECHNICAL');
      await review(id, 'QA');
      expect((await toDone(id, 1).expect(409)).body.error).toBe('approval_required');

      await skip(users.projectAdmin, id, {
        gate: 'APPROVAL',
        reason: 'Signed off on paper',
      }).expect(201);

      await toDone(id, 1).expect(200);
      expect((await taskState(id)).status).toBe('Done');
    });

    it('an approval skip does not waive the QA gate', async () => {
      const id = await inReview();
      await review(id, 'TECHNICAL');
      await skip(users.admin, id, { gate: 'APPROVAL', reason: 'x' }).expect(201);

      expect((await toDone(id, 1).expect(409)).body.error).toBe('qa_required');
    });

    it('an approval request made after the skip brings the approval gate back', async () => {
      const id = await inReview();
      await review(id, 'TECHNICAL');
      await review(id, 'QA');
      await skip(users.admin, id, { gate: 'APPROVAL', reason: 'x' }).expect(201);
      await new Promise((resolve) => setTimeout(resolve, 20));
      await prisma.taskApprovalRequest.create({
        data: {
          taskId: id,
          requestedBy: users.member.id,
          approverId: users.manager2.id,
          status: 'REJECTED',
        },
      });

      expect((await toDone(id, 1).expect(409)).body.error).toBe('approval_required');
    });
  });

  describe('POST /tasks/{id}/gate-skips: Idempotency-Key', () => {
    const skipWithKey = (user: TestUser, taskId: string, payload: object, key: string) =>
      send('post', user, `/tasks/${taskId}/gate-skips`, payload, {
        'Idempotency-Key': key,
      });
    const auditOf = (taskId: string) =>
      prisma.auditEvent.findMany({
        where: {
          affectedEntity: 'tasks',
          affectedRecordId: taskId,
          actionType: 'GATE_SKIPPED',
        },
      });
    const noticesOf = (taskId: string) =>
      prisma.notification.findMany({ where: { referenceId: taskId } });

    it('a retry returns the first skip, with no second event, audit entry or notice', async () => {
      const id = await inReview();
      const key = randomUUID();

      const first = await skipWithKey(users.projectAdmin, id, qa, key).expect(201);
      const second = await skipWithKey(users.projectAdmin, id, qa, key).expect(201);

      expect(second.body).toEqual(first.body);
      expect(await skipEvents(id)).toHaveLength(1);
      expect(await auditOf(id)).toHaveLength(1);
      expect(await noticesOf(id)).toHaveLength(2);
    });

    it('the same key with other details is 409, and nothing more is written', async () => {
      const id = await inReview();
      const key = randomUUID();
      await skipWithKey(users.projectAdmin, id, qa, key).expect(201);

      await skipWithKey(
        users.projectAdmin,
        id,
        { ...qa, reason: 'Another reason' },
        key,
      ).expect(409);
      await skipWithKey(
        users.projectAdmin,
        id,
        { gate: 'REVIEW', reason: qa.reason },
        key,
      ).expect(409);
      const other = await inReview();
      await skipWithKey(users.projectAdmin, other, qa, key).expect(409);

      expect(await skipEvents(id)).toHaveLength(1);
      expect(await skipEvents(other)).toHaveLength(0);
      expect(await auditOf(id)).toHaveLength(1);
    });

    it('without a key a retry is a second skip, as before', async () => {
      const id = await inReview();
      await skip(users.projectAdmin, id, qa).expect(201);
      await skip(users.projectAdmin, id, qa).expect(201);
      expect(await skipEvents(id)).toHaveLength(2);
    });

    it('refuses a repeat from someone without workflow.gate.skip (403), and a bad key (400)', async () => {
      const id = await inReview();
      const key = randomUUID();
      await skipWithKey(users.projectAdmin, id, qa, key).expect(201);
      await skipWithKey(users.member, id, qa, key).expect(403);
      await skipWithKey(users.projectAdmin, id, qa, 'k'.repeat(101)).expect(400);
      await skipWithKey(users.projectAdmin, id, qa, '').expect(400);
      expect(await skipEvents(id)).toHaveLength(1);
    });

    it('two simultaneous copies of one request both get the one skip', async () => {
      const id = await inReview();
      const key = randomUUID();
      const results = await Promise.all([
        skipWithKey(users.projectAdmin, id, qa, key),
        skipWithKey(users.projectAdmin, id, qa, key),
      ]);
      expect(results.map((r) => r.status)).toEqual([201, 201]);
      expect(results[1].body).toEqual(results[0].body);
      expect(await skipEvents(id)).toHaveLength(1);
      expect(await auditOf(id)).toHaveLength(1);
    });
  });
});
