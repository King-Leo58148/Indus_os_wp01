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

describe('Tasks: approvals, request, read, cancel and review hand-off (e2e)', () => {
  const prisma = new PrismaClient();
  const createdUserIds: string[] = [];
  let app: INestApplication;
  let orgId: string;
  let projectId: string;
  let otherProjectId: string;
  let otherListId: string;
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
  const create = (
    user: TestUser | null,
    taskId: string,
    body: object,
    headers?: Record<string, string>,
  ) => send('post', user, `/tasks/${taskId}/reviews`, body, headers);
  const reviewRow = (id: string) => prisma.review.findUniqueOrThrow({ where: { id } });
  const eventsOf = (id: string) =>
    prisma.activityEvent.findMany({ where: { entityId: id }, orderBy: { id: 'asc' } });
  const approvalAudit = (id: string) =>
    prisma.auditEvent.findMany({
      where: { affectedEntity: 'approvals', affectedRecordId: id },
    });
  const noticesOf = (userId: string, referenceId: string) =>
    prisma.notification.findMany({ where: { recipientUserId: userId, referenceId } });
  const body = (reviewer: TestUser, reviewType = 'TECHNICAL') => ({
    reviewType,
    reviewerId: reviewer.id,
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
      data: { name: 'Approvals test', slug: randomUUID() },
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
    [otherProjectId, otherListId] = await createProject();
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

  // Approvals, reviews and their comments restrict deletes (matrix O-7), so they go first.
  afterAll(async () => {
    await prisma.taskApprovalDecision.deleteMany({
      where: { approval: { task: { orgId } } },
    });
    await prisma.taskApprovalRequest.deleteMany({ where: { task: { orgId } } });
    await prisma.reviewComment.deleteMany({ where: { review: { task: { orgId } } } });
    await prisma.review.deleteMany({ where: { task: { orgId } } });
    await prisma.activityEvent.deleteMany({ where: { orgId } });
    await prisma.idempotencyKey.deleteMany({ where: { userId: { in: createdUserIds } } });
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
  // A task the approvals can run on: assignee member, reviewer peer.
  const makeApprovable = (status = 'In Progress') =>
    makeTask({ status, assigneeId: users.member.id, reviewerId: users.peer.id });
  const requestApproval = (
    user: TestUser | null,
    taskId: string,
    payload: object,
    headers?: Record<string, string>,
  ) => send('post', user, `/tasks/${taskId}/approvals`, payload, headers);
  const approvalBody = (approver: TestUser = users.manager2) => ({
    approverId: approver.id,
    dueAt: FUTURE(),
  });
  const cancelApproval = (user: TestUser | null, id: string) =>
    send('post', user, `/approvals/${id}/cancel`);
  const approvalRows = (taskId: string) =>
    prisma.taskApprovalRequest.findMany({
      where: { taskId },
      orderBy: { createdAt: 'asc' },
    });
  const seedApproval = (
    taskId: string,
    createdAt: string,
    extra: {
      id?: string;
      approverId?: string;
      status?: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CHANGES_REQUESTED' | 'CANCELLED';
      dueAt?: string | null;
    } = {},
  ) =>
    prisma.taskApprovalRequest.create({
      data: {
        ...(extra.id ? { id: extra.id } : {}),
        taskId,
        requestedBy: users.peer.id,
        approverId: extra.approverId ?? users.manager2.id,
        status: extra.status ?? 'PENDING',
        dueAt: extra.dueAt === null ? null : new Date(extra.dueAt ?? FUTURE()),
        createdAt: new Date(createdAt),
      },
    });
  const taskState = async (id: string) => {
    const row = await prisma.task.findUniqueOrThrow({
      where: { id },
      include: { status: true },
    });
    return { status: row.status.name, version: row.version };
  };

  describe('POST /tasks/{id}/approvals: who may', () => {
    it.each([
      ['member', () => users.member],
      ['project admin', () => users.projectAdmin],
      ['manager', () => users.manager],
      ['admin', () => users.admin],
    ])('lets a %s request approval', async (_n, who) => {
      const id = await makeApprovable();
      const before = await taskState(id);

      const res = await requestApproval(who(), id, approvalBody()).expect(201);

      expect(res.body).toMatchObject({
        taskId: id,
        requestedBy: who().id,
        approverId: users.manager2.id,
        status: 'PENDING',
        overdue: false,
      });
      expect(await taskState(id)).toEqual(before); // the task does not move
    });

    it('records activity and audit, and notifies the approver', async () => {
      const id = await makeApprovable();

      const res = await requestApproval(users.member, id, approvalBody()).expect(201);

      const events = await eventsOf(id);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        orgId,
        eventType: 'task.approval_requested',
        actorId: users.member.id,
        metadata: { approvalId: res.body.id, reviewId: null },
      });
      expect((await approvalAudit(res.body.id)).map((a) => a.actionType)).toEqual([
        'APPROVAL_REQUESTED',
      ]);
      expect(await noticesOf(users.manager2.id, res.body.id)).toEqual([
        expect.objectContaining({ category: 'APPROVAL_REQUEST' }),
      ]);
    });

    it.each([
      ['project viewer', () => users.projectViewer],
      ['org viewer', () => users.orgViewer],
      ['non-member', () => users.outsider],
      ['member of another project', () => users.elsewhere],
    ])('refuses a %s with 403 and writes nothing', async (_n, who) => {
      const id = await makeApprovable();

      await requestApproval(who(), id, approvalBody()).expect(403);

      expect(await approvalRows(id)).toHaveLength(0);
      expect(await eventsOf(id)).toHaveLength(0);
    });

    it('answers 401, 404 and 400 for no token, a missing or deleted task, a bad id', async () => {
      const id = await makeApprovable();
      await requestApproval(null, id, approvalBody()).expect(401);
      await requestApproval(users.admin, randomUUID(), approvalBody()).expect(404);
      await requestApproval(users.admin, 'nope', approvalBody()).expect(400);
      await prisma.task.update({ where: { id }, data: { deletedAt: new Date() } });
      await requestApproval(users.admin, id, approvalBody()).expect(404);
    });

    it.each(['Done', 'Cancelled'])(
      'answers 409 task_closed for a %s task',
      async (status) => {
        const id = await makeApprovable(status);

        const res = await requestApproval(users.manager, id, approvalBody()).expect(409);

        expect(res.body.error).toBe('task_closed');
        expect(await approvalRows(id)).toHaveLength(0);
      },
    );
  });

  describe('POST /tasks/{id}/approvals: the approver and the deadline', () => {
    it.each([
      ['the requester', () => users.manager2, () => users.manager2],
      ['the assignee', () => users.member, () => users.manager],
      ['the task’s reviewer', () => users.peer, () => users.manager],
    ])('answers 422 when the approver is %s', async (_n, approver, requester) => {
      const id = await makeApprovable();

      await requestApproval(requester(), id, approvalBody(approver())).expect(422);

      expect(await approvalRows(id)).toHaveLength(0);
    });

    it.each([
      ['not in the project', () => users.outsider, /member/],
      ['in another project', () => users.elsewhere, /member/],
      ['a project viewer', () => users.projectViewer, /viewer/],
      ['a member without the manager role', () => users.projectAdmin, /MANAGER role/],
    ])('answers 400 when the approver is %s', async (_n, approver, message) => {
      const id = await makeApprovable();

      const res = await requestApproval(
        users.manager,
        id,
        approvalBody(approver()),
      ).expect(400);

      expect(res.body.message).toMatch(message);
      expect(await approvalRows(id)).toHaveLength(0);
    });

    it('answers 400 for bad input', async () => {
      const id = await makeApprovable();
      const good = approvalBody();

      await requestApproval(users.manager, id, {
        ...good,
        approverId: randomUUID(),
      }).expect(400);
      await requestApproval(users.manager, id, { ...good, approverId: 'x' }).expect(400);
      await requestApproval(users.manager, id, { approverId: good.approverId }).expect(
        400,
      );
      await requestApproval(users.manager, id, { dueAt: good.dueAt }).expect(400);
      await requestApproval(users.manager, id, { ...good, dueAt: 'tomorrow' }).expect(
        400,
      );
      await requestApproval(users.manager, id, {
        ...good,
        dueAt: new Date(Date.now() - 60_000).toISOString(),
      }).expect(400);
      await requestApproval(users.manager, id, { ...good, status: 'APPROVED' }).expect(
        400,
      );
      expect(await approvalRows(id)).toHaveLength(0);
    });
  });

  describe('POST /tasks/{id}/approvals: one at a time, and repeats', () => {
    it('answers 409 approval_pending while one waits, and allows a new one after it is cancelled', async () => {
      const id = await makeApprovable();
      const first = await requestApproval(users.manager, id, approvalBody()).expect(201);

      const second = await requestApproval(users.manager, id, approvalBody()).expect(409);
      expect(second.body.error).toBe('approval_pending');

      await cancelApproval(users.manager, first.body.id).expect(200);
      await requestApproval(users.manager, id, approvalBody()).expect(201);
      expect(await approvalRows(id)).toHaveLength(2);
    });

    it('lets only one of two simultaneous requests win', async () => {
      const id = await makeApprovable();

      const results = await Promise.all([
        requestApproval(users.manager, id, approvalBody()),
        requestApproval(users.manager, id, approvalBody()),
      ]);

      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await approvalRows(id)).toHaveLength(1);
    });

    it('supports Idempotency-Key', async () => {
      const id = await makeApprovable();
      const headers = { 'Idempotency-Key': randomUUID() };
      const payload = approvalBody();

      const first = await requestApproval(users.manager, id, payload, headers).expect(
        201,
      );
      const second = await requestApproval(users.manager, id, payload, headers).expect(
        201,
      );
      await requestApproval(
        users.manager,
        id,
        approvalBody(users.manager),
        headers,
      ).expect(409);
      await requestApproval(users.manager, id, payload, {
        'Idempotency-Key': 'k'.repeat(101),
      }).expect(400);

      expect(second.body).toEqual(first.body);
      expect(await approvalRows(id)).toHaveLength(1);
    });
  });

  describe('reading approvals', () => {
    it.each([
      ['member', () => users.member],
      ['project viewer', () => users.projectViewer],
      ['org viewer', () => users.orgViewer],
      ['admin', () => users.admin],
    ])('lets a %s read an approval', async (_n, who) => {
      const approval = await seedApproval(await makeApprovable(), '2026-12-01T10:00:00Z');

      const res = await send('get', who(), `/approvals/${approval.id}`).expect(200);

      expect(res.body).toMatchObject({ id: approval.id, status: 'PENDING' });
    });

    it('refuses non-members, and answers 404, 400, 401', async () => {
      const id = await makeApprovable();
      const approval = await seedApproval(id, '2026-12-01T10:00:00Z');

      await send('get', users.outsider, `/approvals/${approval.id}`).expect(403);
      await send('get', users.elsewhere, `/approvals/${approval.id}`).expect(403);
      await send('get', users.admin, `/approvals/${randomUUID()}`).expect(404);
      await send('get', users.admin, '/approvals/nope').expect(400);
      await send('get', null, `/approvals/${approval.id}`).expect(401);
      await prisma.task.update({ where: { id }, data: { deletedAt: new Date() } });
      await send('get', users.admin, `/approvals/${approval.id}`).expect(404);
    });

    it('computes overdue from the deadline, for pending requests only', async () => {
      const id = await makeApprovable();
      const late = await seedApproval(id, '2026-12-01T10:00:00Z', {
        dueAt: '2020-01-01T00:00:00Z',
        status: 'REJECTED',
      });
      const pastDue = await seedApproval(id, '2026-12-02T10:00:00Z', {
        dueAt: '2020-01-01T00:00:00Z',
      });
      const noDeadline = await seedApproval(id, '2026-12-03T10:00:00Z', {
        dueAt: null,
        status: 'CANCELLED',
      });

      const overdue = async (approvalId: string) =>
        (await send('get', users.member, `/approvals/${approvalId}`).expect(200)).body
          .overdue;

      expect(await overdue(pastDue.id)).toBe(true);
      expect(await overdue(late.id)).toBe(false);
      expect(await overdue(noDeadline.id)).toBe(false);
    });

    it('lists a task’s approvals newest first, in pages, and guards the task', async () => {
      const id = await makeApprovable();
      const ids = ['d1', 'd2', 'd3', 'd4'].map(
        (n) => `00000000-0000-4000-8000-0000000000${n}`,
      );
      await seedApproval(id, '2026-12-01T10:00:00Z', { id: ids[0], status: 'CANCELLED' });
      await seedApproval(id, '2026-12-02T10:00:00Z', { id: ids[1], status: 'CANCELLED' });
      await seedApproval(id, '2026-12-02T10:00:00Z', { id: ids[2], status: 'CANCELLED' });
      await seedApproval(id, '2026-12-03T10:00:00Z', { id: ids[3] });

      const first = await send(
        'get',
        users.member,
        `/tasks/${id}/approvals?limit=3`,
      ).expect(200);
      expect(first.body.data.map((a: { id: string }) => a.id)).toEqual([
        ids[3],
        ids[2],
        ids[1],
      ]);
      const second = await send(
        'get',
        users.member,
        `/tasks/${id}/approvals?limit=3&cursor=${first.body.next_cursor}`,
      ).expect(200);
      expect(second.body.data.map((a: { id: string }) => a.id)).toEqual([ids[0]]);
      expect(second.body.next_cursor).toBeNull();

      await send('get', users.projectViewer, `/tasks/${id}/approvals`).expect(200);
      await send('get', users.outsider, `/tasks/${id}/approvals`).expect(403);
      await send('get', users.admin, `/tasks/${randomUUID()}/approvals`).expect(404);
      await send('get', users.member, `/tasks/${id}/approvals?limit=0`).expect(400);
      await send('get', users.member, `/tasks/${id}/approvals?cursor=garbage`).expect(
        400,
      );
    });

    it('GET /approvals shows only readable projects, filters, and refuses a foreign cursor', async () => {
      // An approver only this test uses: an admin sees every approval in the
      // database, and other suites add approvals at the same time, so the
      // admin's checks are filtered to this test's own approvals.
      const solo = await createUser('MANAGER');
      const mine = await seedApproval(await makeApprovable(), '2026-12-05T10:00:00Z', {
        approverId: solo.id,
      });
      const theirTask = await makeTask({
        project: otherProjectId,
        list: otherListId,
        assigneeId: null,
        reviewerId: null,
      });
      const theirs = await seedApproval(theirTask, '2026-12-06T10:00:00Z', {
        approverId: users.elsewhere.id,
        status: 'APPROVED',
      });
      const idsOf = (res: { body: { data: { id: string }[] } }) =>
        res.body.data.map((a) => a.id);

      const asMember = await send('get', users.member, '/approvals?limit=100').expect(
        200,
      );
      const asElsewhere = await send(
        'get',
        users.elsewhere,
        '/approvals?limit=100',
      ).expect(200);
      const asAdminMine = await send(
        'get',
        users.admin,
        `/approvals?approverId=${solo.id}&limit=100`,
      ).expect(200);
      expect(idsOf(asMember)).toContain(mine.id);
      expect(idsOf(asMember)).not.toContain(theirs.id);
      expect(idsOf(asElsewhere)).toContain(theirs.id);
      expect(idsOf(asElsewhere)).not.toContain(mine.id);
      expect(idsOf(asAdminMine)).toEqual([mine.id]);
      expect((await send('get', users.outsider, '/approvals').expect(200)).body).toEqual({
        data: [],
        next_cursor: null,
      });

      const byApprover = await send(
        'get',
        users.admin,
        `/approvals?approverId=${users.elsewhere.id}&limit=100`,
      ).expect(200);
      expect(idsOf(byApprover)).toEqual([theirs.id]);
      const byStatus = await send(
        'get',
        users.admin,
        `/approvals?status=APPROVED&approverId=${users.elsewhere.id}&limit=100`,
      ).expect(200);
      expect(idsOf(byStatus)).toEqual([theirs.id]);
      const pendingOnly = await send(
        'get',
        users.admin,
        `/approvals?status=APPROVED&approverId=${solo.id}&limit=100`,
      ).expect(200);
      expect(idsOf(pendingOnly)).toEqual([]);
      const leak = await send(
        'get',
        users.member,
        `/approvals?approverId=${users.elsewhere.id}&limit=100`,
      ).expect(200);
      expect(idsOf(leak)).not.toContain(theirs.id);

      const foreign = Buffer.from(JSON.stringify({ v: 1, id: theirs.id })).toString(
        'base64url',
      );
      await send('get', users.member, `/approvals?cursor=${foreign}`).expect(400);
      await send('get', users.member, '/approvals?status=DONE').expect(400);
      await send('get', null, '/approvals').expect(401);
    });
  });

  describe('POST /approvals/{id}/cancel', () => {
    it('lets the requester cancel a pending request, leaving a task that is not waiting where it is', async () => {
      const id = await makeApprovable();
      const created = await requestApproval(users.member, id, approvalBody()).expect(201);
      const before = await taskState(id);

      const res = await cancelApproval(users.member, created.body.id).expect(200);

      expect(res.body.status).toBe('CANCELLED');
      expect(await taskState(id)).toEqual(before);
      expect((await eventsOf(id)).map((e) => e.eventType)).toEqual([
        'task.approval_requested',
        'task.approval_cancelled',
      ]);
      expect((await approvalAudit(created.body.id)).map((a) => a.actionType)).toContain(
        'APPROVAL_CANCELLED',
      );
      expect(
        (await noticesOf(users.manager2.id, created.body.id)).map((n) => n.title),
      ).toContain('An approval request was cancelled');
      expect(
        (await noticesOf(users.member.id, created.body.id)).filter(
          (n) => n.title === 'An approval request was cancelled',
        ),
      ).toHaveLength(0);
    });

    it.each([
      ['project admin', () => users.projectAdmin],
      ['manager', () => users.manager],
      ['the approver, a manager', () => users.manager2],
      ['admin', () => users.admin],
    ])('C3: lets a %s cancel someone else’s request', async (_n, who) => {
      const created = await requestApproval(
        users.member,
        await makeApprovable(),
        approvalBody(),
      ).expect(201);

      await cancelApproval(who(), created.body.id).expect(200);
    });

    it.each([
      ['another member', () => users.peer],
      ['a project viewer', () => users.projectViewer],
      ['an org viewer', () => users.orgViewer],
      ['a non-member', () => users.outsider],
      ['a member of another project', () => users.elsewhere],
    ])('C3: refuses %s with 403', async (_n, who) => {
      const created = await requestApproval(
        users.member,
        await makeApprovable(),
        approvalBody(),
      ).expect(201);

      await cancelApproval(who(), created.body.id).expect(403);

      const row = await prisma.taskApprovalRequest.findUniqueOrThrow({
        where: { id: created.body.id },
      });
      expect(row.status).toBe('PENDING');
    });

    it('answers 409 for a request that is no longer pending', async () => {
      const id = await makeApprovable();
      const done = await seedApproval(id, '2026-12-01T10:00:00Z', { status: 'APPROVED' });
      const gone = await requestApproval(
        users.member,
        await makeApprovable(),
        approvalBody(),
      ).expect(201);
      await cancelApproval(users.member, gone.body.id).expect(200);

      const first = await cancelApproval(users.manager, done.id).expect(409);
      await cancelApproval(users.manager, gone.body.id).expect(409);

      expect(first.body.error).toBe('approval_not_pending');
    });

    it('answers 404, 400 and 401', async () => {
      await cancelApproval(users.admin, randomUUID()).expect(404);
      await cancelApproval(users.admin, 'nope').expect(400);
      await cancelApproval(null, randomUUID()).expect(401);
    });
  });

  // The review is made through the API, on a task in the given status.
  // A review that already passed, as the gates need (PR 6.3).
  const passedReview = (
    taskId: string,
    reviewType: 'QA' | 'TECHNICAL',
    status = 'PASSED',
  ) =>
    prisma.review.create({
      data: {
        taskId,
        reviewType,
        reviewerId: users.manager.id,
        status: status as never,
        createdBy: users.manager.id,
        createdAt: new Date(Date.now() - 60_000),
        completedAt: new Date(),
        completedBy: users.manager.id,
      },
    });
  // Feature tasks need a passed QA review before approval: it is added here,
  // so these tests stay about the hand-off. The QA gate has its own tests.
  const reviewOn = async (status = 'In Review', qa: string | null = 'PASSED') => {
    const taskId = await makeApprovable(status);
    if (qa) await passedReview(taskId, 'QA', qa);
    const res = await create(users.manager, taskId, body(users.peer)).expect(201);
    return { taskId, reviewId: res.body.id as string };
  };
  const handOff = (reviewId: string, extra: object = {}, user: TestUser = users.peer) =>
    complete(user, reviewId, {
      status: 'PASSED',
      summary: 'Ready for sign-off',
      approverId: users.manager2.id,
      approvalDueAt: FUTURE(),
      ...extra,
    });
  const complete = (user: TestUser | null, id: string, payload: object) =>
    send('post', user, `/reviews/${id}/complete`, payload);

  describe('the QA gate on the hand-off (PR 6.3)', () => {
    it.each([
      ['no QA review', null],
      ['a failed QA review', 'FAILED'],
      ['a pending QA review', 'PENDING'],
    ])(
      'refuses a Feature task with %s: 409 qa_required, nothing written',
      async (_n, qa) => {
        const { taskId, reviewId } = await reviewOn('In Review', qa);
        const before = await taskState(taskId);

        const res = await handOff(reviewId).expect(409);

        expect(res.body.error).toBe('qa_required');
        expect((await reviewRow(reviewId)).status).toBe('PENDING');
        expect(await taskState(taskId)).toEqual(before);
        expect(await approvalRows(taskId)).toHaveLength(0);
      },
    );

    it('does not count a cancelled QA review, even a newer one over a pass', async () => {
      const { taskId, reviewId } = await reviewOn('In Review', 'FAILED');
      await passedReview(taskId, 'QA', 'CANCELLED');

      expect((await handOff(reviewId).expect(409)).body.error).toBe('qa_required');
    });

    it('lets a plain Task through without QA (the default for that type)', async () => {
      const { id: plainType } = await prisma.taskType.upsert({
        where: { orgId_code: { orgId, code: 'task' } },
        update: {},
        create: { orgId, code: 'task', name: 'Task' },
      });
      const taskId = await makeApprovable('In Review');
      await prisma.task.update({
        where: { id: taskId },
        data: { taskTypeId: plainType },
      });
      const res = await create(users.manager, taskId, body(users.peer)).expect(201);

      await handOff(res.body.id).expect(200);

      expect((await taskState(taskId)).status).toBe('Awaiting Approval');
    });

    it('hands off from the QA status when the QA review passes', async () => {
      const taskId = await makeApprovable('QA');
      await passedReview(taskId, 'TECHNICAL');
      const res = await create(users.manager, taskId, body(users.peer, 'QA')).expect(201);

      await handOff(res.body.id).expect(200);

      expect((await taskState(taskId)).status).toBe('Awaiting Approval');
    });

    it('refuses from the QA status with review_required when no other review passed', async () => {
      const taskId = await makeApprovable('QA');
      const res = await create(users.manager, taskId, body(users.peer, 'QA')).expect(201);

      expect((await handOff(res.body.id).expect(409)).body.error).toBe('review_required');
      expect((await taskState(taskId)).status).toBe('QA');
    });
  });

  describe('completing a review with an approver (the hand-off)', () => {
    it.each(['PASSED', 'PASSED_WITH_NOTES'])(
      'with %s it records the outcome, requests approval and moves the task, together',
      async (status) => {
        const { taskId, reviewId } = await reviewOn();
        const before = await taskState(taskId);

        const res = await handOff(reviewId, { status }).expect(200);

        expect(res.body).toMatchObject({ id: reviewId, status });
        expect(res.body.approval).toMatchObject({
          taskId,
          requestedBy: users.peer.id,
          approverId: users.manager2.id,
          status: 'PENDING',
        });
        expect(await taskState(taskId)).toEqual({
          status: 'Awaiting Approval',
          version: before.version + 1,
        });
        expect(await approvalRows(taskId)).toHaveLength(1);
        const types = (await eventsOf(taskId)).map((e) => e.eventType);
        expect(types).toEqual([
          'task.review_requested',
          'task.review_completed',
          'task.approval_requested',
          'task.status_changed',
        ]);
        const moved = (await eventsOf(taskId)).find(
          (e) => e.eventType === 'task.status_changed',
        );
        expect(moved).toMatchObject({
          actorId: users.peer.id,
          beforeJson: { status: 'In Review', version: before.version },
          afterJson: { status: 'Awaiting Approval', version: before.version + 1 },
          metadata: { via: 'review_completed', reviewId },
        });
        expect(
          (await approvalAudit(res.body.approval.id)).map((a) => a.actionType),
        ).toEqual(['APPROVAL_REQUESTED']);
        expect(await noticesOf(users.manager2.id, res.body.approval.id)).toEqual([
          expect.objectContaining({ category: 'APPROVAL_REQUEST' }),
        ]);
      },
    );

    it('lets an admin complete with a hand-off; the admin is the requester', async () => {
      const { taskId, reviewId } = await reviewOn();

      const res = await handOff(reviewId, {}, users.admin).expect(200);

      expect(res.body.approval.requestedBy).toBe(users.admin.id);
      expect((await taskState(taskId)).status).toBe('Awaiting Approval');
    });

    it('records only the outcome when no approver is given', async () => {
      const { taskId, reviewId } = await reviewOn();
      const before = await taskState(taskId);

      const res = await complete(users.peer, reviewId, {
        status: 'PASSED',
        summary: 'ok',
      }).expect(200);

      expect(res.body.approval).toBeNull();
      expect(await taskState(taskId)).toEqual(before);
      expect(await approvalRows(taskId)).toHaveLength(0);
    });

    it('a cancelled approval sends the waiting task back to In Review', async () => {
      const { taskId, reviewId } = await reviewOn();
      const done = await handOff(reviewId).expect(200);
      const waiting = await taskState(taskId);

      await cancelApproval(users.peer, done.body.approval.id).expect(200);

      expect(await taskState(taskId)).toEqual({
        status: 'In Review',
        version: waiting.version + 1,
      });
      const back = (await eventsOf(taskId)).filter(
        (e) => e.eventType === 'task.status_changed',
      );
      expect(back).toHaveLength(2);
      expect(back[1].metadata).toMatchObject({ via: 'approval_cancelled' });
    });

    it('answers 409 approval_not_allowed when the task is not in review, and writes nothing', async () => {
      const { taskId, reviewId } = await reviewOn('In Progress');
      const before = await taskState(taskId);

      const res = await handOff(reviewId).expect(409);

      expect(res.body.error).toBe('approval_not_allowed');
      expect(await taskState(taskId)).toEqual(before);
      expect((await reviewRow(reviewId)).status).toBe('PENDING');
      expect(await approvalRows(taskId)).toHaveLength(0);
    });

    it('rolls the whole completion back when an approval is already waiting', async () => {
      const { taskId, reviewId } = await reviewOn();
      await seedApproval(taskId, '2026-12-01T10:00:00Z');
      const before = await taskState(taskId);

      const res = await handOff(reviewId).expect(409);

      expect(res.body.error).toBe('approval_pending');
      expect((await reviewRow(reviewId)).status).toBe('PENDING');
      expect(await taskState(taskId)).toEqual(before);
      expect(await approvalRows(taskId)).toHaveLength(1);
      expect((await eventsOf(taskId)).map((e) => e.eventType)).toEqual([
        'task.review_requested',
      ]);
    });

    it.each([
      ['a failed review', { status: 'FAILED' }],
      ['an approver without a deadline', { approvalDueAt: undefined }],
      ['a deadline without an approver', { approverId: undefined }],
      ['a deadline in the past', { approvalDueAt: '2020-01-01T00:00:00Z' }],
      ['a deadline that is not a date', { approvalDueAt: 'soon' }],
      ['an approver who is not a user', { approverId: randomUUID() }],
      ['an approver outside the project', { approverId: 'OUTSIDER' }],
      ['an approver without the manager role', { approverId: 'PROJECT_ADMIN' }],
    ])('answers 400 for %s, leaving everything as it was', async (_n, extra) => {
      const { taskId, reviewId } = await reviewOn();
      const before = await taskState(taskId);
      const resolved = Object.fromEntries(
        Object.entries(extra).map(([key, value]) => [
          key,
          value === 'OUTSIDER'
            ? users.outsider.id
            : value === 'PROJECT_ADMIN'
              ? users.projectAdmin.id
              : value,
        ]),
      );

      await handOff(reviewId, resolved).expect(400);

      expect((await reviewRow(reviewId)).status).toBe('PENDING');
      expect(await taskState(taskId)).toEqual(before);
      expect(await approvalRows(taskId)).toHaveLength(0);
    });

    it.each([
      ['the assignee', () => users.member],
      ['the person completing the review', () => users.peer],
    ])('answers 422 when the approver is %s', async (_n, approver) => {
      const { taskId, reviewId } = await reviewOn();

      await handOff(reviewId, { approverId: approver().id }).expect(422);

      expect((await reviewRow(reviewId)).status).toBe('PENDING');
      expect(await approvalRows(taskId)).toHaveLength(0);
    });

    it('still refuses someone who is not the reviewer, with or without a hand-off', async () => {
      const { taskId, reviewId } = await reviewOn();

      await handOff(reviewId, {}, users.member).expect(403);
      await handOff(reviewId, {}, users.manager).expect(403);

      expect((await reviewRow(reviewId)).status).toBe('PENDING');
      expect(await approvalRows(taskId)).toHaveLength(0);
    });
  });

  describe('Idempotency-Key on cancel and on complete (run 3)', () => {
    it('cancel: a repeat replays the first result and moves the task only once', async () => {
      const { reviewId, taskId } = await reviewOn();
      const handed = await handOff(reviewId).expect(200);
      const approvalId = handed.body.approval.id as string;
      const key = { 'Idempotency-Key': randomUUID() };

      const first = await send(
        'post',
        users.peer,
        `/approvals/${approvalId}/cancel`,
        undefined,
        key,
      ).expect(200);
      const afterFirst = await taskState(taskId);
      const second = await send(
        'post',
        users.peer,
        `/approvals/${approvalId}/cancel`,
        undefined,
        key,
      ).expect(200);

      expect(second.body).toEqual(first.body);
      expect(afterFirst.status).toBe('In Review');
      expect(await taskState(taskId)).toEqual(afterFirst);
      const types = (await eventsOf(taskId)).map((e) => e.eventType);
      expect(types.filter((t) => t === 'task.approval_cancelled')).toHaveLength(1);
      expect(
        (await approvalAudit(approvalId)).filter(
          (a) => a.actionType === 'APPROVAL_CANCELLED',
        ),
      ).toHaveLength(1);
    });

    it('cancel: without a key a repeat is 409; a key is per approval; a bad key is 400', async () => {
      const a = await requestApproval(
        users.member,
        await makeApprovable(),
        approvalBody(),
      ).expect(201);
      const b = await requestApproval(
        users.member,
        await makeApprovable(),
        approvalBody(),
      ).expect(201);
      await cancelApproval(users.member, a.body.id).expect(200);
      await cancelApproval(users.member, a.body.id).expect(409);

      const key = { 'Idempotency-Key': randomUUID() };
      await send(
        'post',
        users.member,
        `/approvals/${b.body.id}/cancel`,
        undefined,
        key,
      ).expect(200);
      // The same key on another approval is a different request: 409.
      const c = await requestApproval(
        users.member,
        await makeApprovable(),
        approvalBody(),
      ).expect(201);
      await send(
        'post',
        users.member,
        `/approvals/${c.body.id}/cancel`,
        undefined,
        key,
      ).expect(409);
      expect(
        (await prisma.taskApprovalRequest.findUniqueOrThrow({ where: { id: c.body.id } }))
          .status,
      ).toBe('PENDING');

      await send('post', users.member, `/approvals/${c.body.id}/cancel`, undefined, {
        'Idempotency-Key': 'k'.repeat(101),
      }).expect(400);
    });

    it('cancel: a repeat from someone who may not cancel is refused (403)', async () => {
      const created = await requestApproval(
        users.member,
        await makeApprovable(),
        approvalBody(),
      ).expect(201);
      const key = { 'Idempotency-Key': randomUUID() };
      await send(
        'post',
        users.member,
        `/approvals/${created.body.id}/cancel`,
        undefined,
        key,
      ).expect(200);
      await send(
        'post',
        users.peer,
        `/approvals/${created.body.id}/cancel`,
        undefined,
        key,
      ).expect(403);
    });

    it('complete with a hand-off: a repeat replays the result, with one approval and one move', async () => {
      const { reviewId, taskId } = await reviewOn();
      const payload = {
        status: 'PASSED',
        summary: 'Ready for sign-off',
        approverId: users.manager2.id,
        approvalDueAt: FUTURE(),
      };
      const key = { 'Idempotency-Key': randomUUID() };

      const first = await send(
        'post',
        users.peer,
        `/reviews/${reviewId}/complete`,
        payload,
        key,
      ).expect(200);
      const afterFirst = await taskState(taskId);
      const second = await send(
        'post',
        users.peer,
        `/reviews/${reviewId}/complete`,
        payload,
        key,
      ).expect(200);

      expect(second.body).toEqual(first.body);
      expect(first.body.approval).toMatchObject({ status: 'PENDING' });
      expect(await approvalRows(taskId)).toHaveLength(1);
      expect(await taskState(taskId)).toEqual(afterFirst);
      expect((await eventsOf(taskId)).map((e) => e.eventType)).toEqual([
        'task.review_requested',
        'task.review_completed',
        'task.approval_requested',
        'task.status_changed',
      ]);
      expect(await noticesOf(users.manager2.id, first.body.approval.id)).toHaveLength(1);
    });

    it('complete: the key with other details is 409; without a key a repeat is review_not_pending', async () => {
      const { reviewId } = await reviewOn();
      const key = { 'Idempotency-Key': randomUUID() };
      await send(
        'post',
        users.peer,
        `/reviews/${reviewId}/complete`,
        { status: 'PASSED', summary: 'ok' },
        key,
      ).expect(200);
      await send(
        'post',
        users.peer,
        `/reviews/${reviewId}/complete`,
        { status: 'FAILED', summary: 'ok' },
        key,
      ).expect(409);
      const plain = await complete(users.peer, reviewId, {
        status: 'PASSED',
        summary: 'ok',
      }).expect(409);
      expect(plain.body.error).toBe('review_not_pending');
      expect((await reviewRow(reviewId)).status).toBe('PASSED');
    });

    it('complete: a repeat from someone who is not the reviewer is refused (403); a bad key is 400', async () => {
      const { reviewId } = await reviewOn();
      const key = { 'Idempotency-Key': randomUUID() };
      const payload = { status: 'PASSED', summary: 'ok' };
      await send(
        'post',
        users.peer,
        `/reviews/${reviewId}/complete`,
        payload,
        key,
      ).expect(200);
      await send(
        'post',
        users.member,
        `/reviews/${reviewId}/complete`,
        payload,
        key,
      ).expect(403);

      const other = await reviewOn();
      await send('post', users.peer, `/reviews/${other.reviewId}/complete`, payload, {
        'Idempotency-Key': '',
      }).expect(400);
      expect((await reviewRow(other.reviewId)).status).toBe('PENDING');
    });

    it('complete: two simultaneous copies of one request both get the one result', async () => {
      const { reviewId, taskId } = await reviewOn();
      const payload = {
        status: 'PASSED',
        summary: 'Ready',
        approverId: users.manager2.id,
        approvalDueAt: FUTURE(),
      };
      const key = { 'Idempotency-Key': randomUUID() };

      const results = await Promise.all([
        send('post', users.peer, `/reviews/${reviewId}/complete`, payload, key),
        send('post', users.peer, `/reviews/${reviewId}/complete`, payload, key),
      ]);

      expect(results.map((r) => r.status)).toEqual([200, 200]);
      expect(results[1].body).toEqual(results[0].body);
      expect(await approvalRows(taskId)).toHaveLength(1);
    });
  });

  describe('approval.requested event: one notice to the approver (PR B)', () => {
    // Notices for an approval request, linked to the approval by Developer 1's
    // subscriber (referenceEntity 'approvals').
    const requestNotices = (approvalId: string) =>
      prisma.notification.findMany({
        where: { referenceEntity: 'approvals', referenceId: approvalId },
      });
    // `2026-12-21 09:00 UTC`, as Developer 1's notice writes a deadline.
    const utcMinute = (iso: string) =>
      `${new Date(iso).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

    it('tells the approver once, with the task title and the deadline, keyed by the approval', async () => {
      const id = await makeApprovable();
      const payload = approvalBody();

      const res = await requestApproval(users.member, id, payload).expect(201);

      const notices = await requestNotices(res.body.id);
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({
        recipientUserId: users.manager2.id,
        category: 'APPROVAL_REQUEST',
        title: 'Approval requested: "Original title"',
        idempotencyKey: `approval.requested:${res.body.id}`,
      });
      expect(notices[0].message).toBe(
        `"Original title" needs your approval by ${utcMinute(payload.dueAt)}.`,
      );
      // The old direct notice is gone.
      expect(
        await prisma.notification.count({
          where: { referenceId: res.body.id, title: 'Your approval is requested' },
        }),
      ).toBe(0);
    });

    it('a request replayed with the same Idempotency-Key notifies once', async () => {
      const id = await makeApprovable();
      const headers = { 'Idempotency-Key': randomUUID() };
      const payload = approvalBody();
      const first = await requestApproval(users.member, id, payload, headers).expect(201);
      const again = await requestApproval(users.member, id, payload, headers).expect(201);
      expect(again.body.id).toBe(first.body.id);
      expect(await requestNotices(first.body.id)).toHaveLength(1);
    });

    it('a refused request notifies nobody', async () => {
      const id = await makeApprovable();
      const first = await requestApproval(users.member, id, approvalBody()).expect(201);
      const toApprover = () =>
        prisma.notification.count({ where: { recipientUserId: users.manager2.id } });
      const before = await toApprover();
      // A second while one waits (409), the requester as approver (422), and a
      // project viewer (403).
      await requestApproval(users.member, id, approvalBody()).expect(409);
      await requestApproval(users.member, id, approvalBody(users.member)).expect(422);
      await requestApproval(users.projectViewer, id, approvalBody()).expect(403);
      expect(await toApprover()).toBe(before);
      expect(await approvalRows(id)).toHaveLength(1);
      expect(await requestNotices(first.body.id)).toHaveLength(1);
    });

    it('the review hand-off tells the approver once, keyed by the approval', async () => {
      const { reviewId } = await reviewOn();
      const res = await handOff(reviewId, { status: 'PASSED' }).expect(200);
      const notices = await requestNotices(res.body.approval.id);
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({
        recipientUserId: users.manager2.id,
        idempotencyKey: `approval.requested:${res.body.approval.id}`,
      });
    });
  });

  describe('pendingApproval on GET /tasks/{id} (run 3)', () => {
    const getTask = (user: TestUser, id: string) => send('get', user, `/tasks/${id}`);

    it('shows the waiting request, then null once it is decided or cancelled', async () => {
      const id = await makeApprovable();
      expect(
        (await getTask(users.member, id).expect(200)).body.pendingApproval,
      ).toBeNull();

      const created = await requestApproval(users.member, id, approvalBody()).expect(201);
      for (const who of [users.member, users.projectViewer, users.admin]) {
        const res = await getTask(who, id).expect(200);
        expect(res.body.pendingApproval).toMatchObject({
          id: created.body.id,
          taskId: id,
          status: 'PENDING',
          approverId: users.manager2.id,
          decisions: [],
        });
      }

      await cancelApproval(users.member, created.body.id).expect(200);
      expect(
        (await getTask(users.member, id).expect(200)).body.pendingApproval,
      ).toBeNull();

      const again = await requestApproval(users.member, id, approvalBody()).expect(201);
      await send('post', users.manager2, `/approvals/${again.body.id}/decisions`, {
        decision: 'APPROVED',
      }).expect(200);
      expect(
        (await getTask(users.member, id).expect(200)).body.pendingApproval,
      ).toBeNull();
    });

    it('shows the request made by the review hand-off', async () => {
      const { reviewId, taskId } = await reviewOn();
      const handed = await handOff(reviewId).expect(200);
      const res = await getTask(users.member, taskId).expect(200);
      expect(res.body.pendingApproval.id).toBe(handed.body.approval.id);
    });

    it('is not added to other task routes, and outsiders still get 403', async () => {
      const id = await makeApprovable();
      await requestApproval(users.member, id, approvalBody()).expect(201);
      const list = await send(
        'get',
        users.member,
        `/tasks?projectId=${projectId}`,
      ).expect(200);
      const item = list.body.data.find((t: { id: string }) => t.id === id);
      expect(item).toBeDefined();
      expect(item).not.toHaveProperty('pendingApproval');
      await getTask(users.outsider, id).expect(403);
    });
  });
});
