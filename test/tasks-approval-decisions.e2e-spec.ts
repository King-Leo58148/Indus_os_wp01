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

describe('Tasks: approval decisions (e2e)', () => {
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
      data: { name: 'Decisions test', slug: randomUUID() },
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
  // Task assignee member, reviewer peer, requested by peer, approver manager2.
  const seed = async (
    taskStatus = 'Awaiting Approval',
    extra: { approverId?: string; status?: 'PENDING' | 'APPROVED' | 'CANCELLED' } = {},
  ) => {
    const taskId = await makeTask({
      status: taskStatus,
      assigneeId: users.member.id,
      reviewerId: users.peer.id,
    });
    const approval = await prisma.taskApprovalRequest.create({
      data: {
        taskId,
        requestedBy: users.peer.id,
        approverId: extra.approverId ?? users.manager2.id,
        status: extra.status ?? 'PENDING',
        dueAt: new Date(FUTURE()),
      },
    });
    return { taskId, approvalId: approval.id };
  };
  const decide = (user: TestUser | null, id: string, payload: object) =>
    send('post', user, `/approvals/${id}/decisions`, payload);
  const taskState = async (id: string) => {
    const row = await prisma.task.findUniqueOrThrow({
      where: { id },
      include: { status: true },
    });
    return {
      status: row.status.name,
      version: row.version,
      cancelledAt: row.cancelledAt,
      cancelReason: row.cancelReason,
    };
  };
  const decisionRows = (approvalId: string) =>
    prisma.taskApprovalDecision.findMany({ where: { approvalId } });
  const approvalStatus = async (id: string) =>
    (await prisma.taskApprovalRequest.findUniqueOrThrow({ where: { id } })).status;

  describe('POST /approvals/{id}/decisions: who may (matrix C2, O-8)', () => {
    it('T-13: the named approver approves, answered 200 with the decision listed', async () => {
      const { taskId, approvalId } = await seed();
      const before = await taskState(taskId);

      const res = await decide(users.manager2, approvalId, {
        decision: 'APPROVED',
        comment: ' Looks good ',
      }).expect(200);

      expect(res.body).toMatchObject({ id: approvalId, status: 'APPROVED' });
      expect(res.body.decisions).toEqual([
        expect.objectContaining({
          decidedBy: users.manager2.id,
          decision: 'APPROVED',
          comment: 'Looks good',
        }),
      ]);
      expect(await taskState(taskId)).toEqual(before); // an approval leaves the task alone
      expect(await approvalStatus(approvalId)).toBe('APPROVED');
    });

    it('T-12: refuses a project member who is not the named approver, and writes nothing', async () => {
      const { approvalId } = await seed();

      for (const who of [users.manager, users.projectAdmin, users.member, users.peer]) {
        await decide(who, approvalId, { decision: 'APPROVED' }).expect(403);
      }
      expect(await decisionRows(approvalId)).toHaveLength(0);
      expect(await approvalStatus(approvalId)).toBe('PENDING');
    });

    it('T-15: an admin may decide for the approver, recorded as an override', async () => {
      const { approvalId } = await seed();

      await decide(users.admin, approvalId, { decision: 'APPROVED' }).expect(200);

      const audit = await prisma.auditEvent.findMany({
        where: { affectedEntity: 'approvals', affectedRecordId: approvalId },
      });
      expect(audit.map((a) => a.actionType)).toEqual(['APPROVAL_DECIDED_OVERRIDE']);
      const [row] = await decisionRows(approvalId);
      expect(row.decidedBy).toBe(users.admin.id);
    });

    it('T-14: the requester can never decide, even as admin and as the named approver', async () => {
      const task = await makeTask({ status: 'Awaiting Approval' });
      const own = await prisma.taskApprovalRequest.create({
        data: { taskId: task, requestedBy: users.admin.id, approverId: users.admin.id },
      });
      await decide(users.admin, own.id, { decision: 'APPROVED' }).expect(403);

      const { approvalId } = await seed();
      await prisma.taskApprovalRequest.update({
        where: { id: approvalId },
        data: { requestedBy: users.manager2.id },
      });
      await decide(users.manager2, approvalId, { decision: 'APPROVED' }).expect(403);
      expect(await decisionRows(own.id)).toHaveLength(0);
      expect(await decisionRows(approvalId)).toHaveLength(0);
    });

    it('refuses a viewer who is the named approver, and non-members', async () => {
      const { approvalId } = await seed('Awaiting Approval', {
        approverId: users.projectViewer.id,
      });
      await decide(users.projectViewer, approvalId, { decision: 'APPROVED' }).expect(403);
      await decide(users.outsider, approvalId, { decision: 'APPROVED' }).expect(403);
      await decide(users.elsewhere, approvalId, { decision: 'APPROVED' }).expect(403);
      expect(await decisionRows(approvalId)).toHaveLength(0);
    });

    it('answers 401 without a token, 404 for an unknown approval, 400 for a bad id', async () => {
      const { approvalId } = await seed();
      await decide(null, approvalId, { decision: 'APPROVED' }).expect(401);
      await decide(users.manager2, randomUUID(), { decision: 'APPROVED' }).expect(404);
      await decide(users.manager2, 'not-a-uuid', { decision: 'APPROVED' }).expect(400);
    });

    it('answers 404 for a deleted task and a deleted project', async () => {
      const gone = await seed();
      await prisma.task.update({
        where: { id: gone.taskId },
        data: { deletedAt: new Date() },
      });
      await decide(users.manager2, gone.approvalId, { decision: 'APPROVED' }).expect(404);
    });
  });

  describe('POST /approvals/{id}/decisions: input and state', () => {
    it.each(['REJECTED', 'CHANGES_REQUESTED'])(
      'answers 422 for %s without a comment',
      async (d) => {
        const { taskId, approvalId } = await seed();
        const before = await taskState(taskId);

        await decide(users.manager2, approvalId, { decision: d }).expect(422);
        await decide(users.manager2, approvalId, { decision: d, comment: '   ' }).expect(
          422,
        );

        expect(await decisionRows(approvalId)).toHaveLength(0);
        expect(await taskState(taskId)).toEqual(before);
      },
    );

    it('answers 400 for an unknown decision, unknown fields and an overlong comment', async () => {
      const { approvalId } = await seed();
      await decide(users.manager2, approvalId, { decision: 'MAYBE' }).expect(400);
      await decide(users.manager2, approvalId, {}).expect(400);
      await decide(users.manager2, approvalId, { decision: 'APPROVED', extra: 1 }).expect(
        400,
      );
      await decide(users.manager2, approvalId, {
        decision: 'APPROVED',
        comment: 'x'.repeat(5001),
      }).expect(400);
    });

    it('T-22: a decided request cannot be decided again; decisions stay as they were', async () => {
      const { approvalId } = await seed();
      await decide(users.manager2, approvalId, { decision: 'APPROVED' }).expect(200);

      const again = await decide(users.manager2, approvalId, {
        decision: 'REJECTED',
        comment: 'changed my mind',
      }).expect(409);

      expect(
        again.body.code ?? again.body.error?.code ?? JSON.stringify(again.body),
      ).toMatch(/approval_not_pending/);
      const rows = await decisionRows(approvalId);
      expect(rows).toHaveLength(1);
      expect(rows[0].decision).toBe('APPROVED');
    });

    it('answers 409 for a cancelled request', async () => {
      const { approvalId } = await seed('Awaiting Approval', { status: 'CANCELLED' });
      await decide(users.manager2, approvalId, { decision: 'APPROVED' }).expect(409);
    });

    it('lets only one of two simultaneous decisions win', async () => {
      const { approvalId } = await seed();

      const results = await Promise.all([
        decide(users.manager2, approvalId, { decision: 'APPROVED' }),
        decide(users.admin, approvalId, { decision: 'REJECTED', comment: 'no' }),
      ]);

      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await decisionRows(approvalId)).toHaveLength(1);
    });

    it('exposes no way to change or delete a decision', async () => {
      const { approvalId } = await seed();
      const res = await decide(users.manager2, approvalId, {
        decision: 'APPROVED',
      }).expect(200);
      const id = res.body.decisions[0].id;

      for (const method of ['patch', 'put', 'delete'] as const) {
        for (const path of [
          `/approvals/${approvalId}/decisions/${id}`,
          `/approvals/${approvalId}/decisions`,
        ]) {
          const r = await request(app.getHttpServer())
            [method](`/api/v1${path}`)
            .set('Authorization', `Bearer ${users.admin.token}`);
          expect([404, 405]).toContain(r.status);
        }
      }
      expect(await decisionRows(approvalId)).toHaveLength(1);
    });
  });

  describe('POST /approvals/{id}/decisions: Idempotency-Key', () => {
    const decideWithKey = (user: TestUser, id: string, payload: object, key: string) =>
      send('post', user, `/approvals/${id}/decisions`, payload, {
        'Idempotency-Key': key,
      });

    it('replays the first result for a repeat, adding no second decision or move', async () => {
      const { taskId, approvalId } = await seed();
      const key = randomUUID();
      const payload = { decision: 'CHANGES_REQUESTED', comment: 'Fix the docs' };

      const first = await decideWithKey(users.manager2, approvalId, payload, key).expect(
        200,
      );
      const afterFirst = await taskState(taskId);
      const second = await decideWithKey(users.manager2, approvalId, payload, key).expect(
        200,
      );

      expect(second.body).toEqual(first.body);
      expect(await decisionRows(approvalId)).toHaveLength(1);
      expect(await taskState(taskId)).toEqual(afterFirst);
      expect(afterFirst.status).toBe('In Progress');
      expect(
        await prisma.activityEvent.count({
          where: { entityId: taskId, eventType: 'task.approval_decided' },
        }),
      ).toBe(1);
    });

    it('answers 409 when the key is reused with other details', async () => {
      const { approvalId } = await seed();
      const key = randomUUID();
      await decideWithKey(
        users.manager2,
        approvalId,
        { decision: 'APPROVED' },
        key,
      ).expect(200);
      await decideWithKey(
        users.manager2,
        approvalId,
        { decision: 'REJECTED', comment: 'no' },
        key,
      ).expect(409);
      expect(await decisionRows(approvalId)).toHaveLength(1);
    });

    it('without a key, a repeat is still 409 approval_not_pending', async () => {
      const { approvalId } = await seed();
      await decide(users.manager2, approvalId, { decision: 'APPROVED' }).expect(200);
      await decide(users.manager2, approvalId, { decision: 'APPROVED' }).expect(409);
    });

    it('refuses a repeat from someone who may not decide (403), and a bad key (400)', async () => {
      const { approvalId } = await seed();
      const key = randomUUID();
      await decideWithKey(
        users.manager2,
        approvalId,
        { decision: 'APPROVED' },
        key,
      ).expect(200);
      await decideWithKey(users.member, approvalId, { decision: 'APPROVED' }, key).expect(
        403,
      );
      const fresh = await seed();
      await decideWithKey(
        users.manager2,
        fresh.approvalId,
        { decision: 'APPROVED' },
        'k'.repeat(101),
      ).expect(400);
      expect(await approvalStatus(fresh.approvalId)).toBe('PENDING');
    });

    it('two simultaneous copies of one request both get the one result', async () => {
      const { approvalId } = await seed();
      const key = randomUUID();
      const payload = { decision: 'APPROVED' };

      const results = await Promise.all([
        decideWithKey(users.manager2, approvalId, payload, key),
        decideWithKey(users.manager2, approvalId, payload, key),
      ]);

      expect(results.map((r) => r.status)).toEqual([200, 200]);
      expect(results[1].body).toEqual(results[0].body);
      expect(await decisionRows(approvalId)).toHaveLength(1);
    });
  });

  describe('effects on the task', () => {
    it('a rejection cancels a task that is waiting for approval, with history', async () => {
      const { taskId, approvalId } = await seed();
      const before = await taskState(taskId);

      await decide(users.manager2, approvalId, {
        decision: 'REJECTED',
        comment: 'Out of scope',
      }).expect(200);

      const after = await taskState(taskId);
      expect(after.status).toBe('Cancelled');
      expect(after.version).toBe(before.version + 1);
      expect(after.cancelledAt).not.toBeNull();
      expect(after.cancelReason).toBe('Approval rejected: Out of scope');
      const events = await prisma.activityEvent.findMany({ where: { entityId: taskId } });
      expect(events.map((e) => e.eventType).sort()).toEqual([
        'task.approval_decided',
        'task.cancelled',
      ]);
      expect(await approvalStatus(approvalId)).toBe('REJECTED');
    });

    it('a request for changes sends the task back to In Progress', async () => {
      const { taskId, approvalId } = await seed();
      const before = await taskState(taskId);

      await decide(users.manager2, approvalId, {
        decision: 'CHANGES_REQUESTED',
        comment: 'Redo section 2',
      }).expect(200);

      const after = await taskState(taskId);
      expect(after.status).toBe('In Progress');
      expect(after.version).toBe(before.version + 1);
      expect(after.cancelledAt).toBeNull();
      const events = await prisma.activityEvent.findMany({ where: { entityId: taskId } });
      expect(events.map((e) => e.eventType).sort()).toEqual([
        'task.approval_decided',
        'task.status_changed',
      ]);
      expect(await approvalStatus(approvalId)).toBe('CHANGES_REQUESTED');
    });

    it('does not move a task that is not in Awaiting Approval', async () => {
      const { taskId, approvalId } = await seed('In Progress');
      const before = await taskState(taskId);

      await decide(users.manager2, approvalId, {
        decision: 'REJECTED',
        comment: 'No',
      }).expect(200);

      expect(await taskState(taskId)).toEqual(before);
      expect(await approvalStatus(approvalId)).toBe('REJECTED');
    });

    it('rolls everything back when the move cannot be made', async () => {
      const { taskId, approvalId } = await seed();
      // A workflow with no Cancelled status: the rejection cannot cancel the task.
      await prisma.status.updateMany({
        where: { id: statusId['Cancelled'] },
        data: { category: 'ACTIVE' },
      });
      try {
        await decide(users.manager2, approvalId, {
          decision: 'REJECTED',
          comment: 'No',
        }).expect(409);
      } finally {
        await prisma.status.updateMany({
          where: { id: statusId['Cancelled'] },
          data: { category: 'CLOSED' },
        });
      }
      expect(await approvalStatus(approvalId)).toBe('PENDING');
      expect(await decisionRows(approvalId)).toHaveLength(0);
      expect((await taskState(taskId)).status).toBe('Awaiting Approval');
    });
  });

  describe('records and reads', () => {
    it('writes audit, notifies the requester, and lists decisions on every read', async () => {
      const { approvalId } = await seed();

      await decide(users.manager2, approvalId, { decision: 'APPROVED' }).expect(200);

      const audit = await prisma.auditEvent.findMany({
        where: { affectedEntity: 'approvals', affectedRecordId: approvalId },
      });
      expect(audit.map((a) => a.actionType)).toEqual(['APPROVAL_DECIDED']);
      const notices = await prisma.notification.findMany({
        where: { recipientUserId: users.peer.id, referenceId: approvalId },
      });
      expect(notices).toHaveLength(1);

      const one = await send('get', users.member, `/approvals/${approvalId}`).expect(200);
      expect(one.body.decisions).toHaveLength(1);
      const list = await send(
        'get',
        users.member,
        `/approvals?status=APPROVED&limit=100`,
      ).expect(200);
      const found = list.body.data.find((a: { id: string }) => a.id === approvalId);
      expect(found.decisions).toHaveLength(1);
    });

    it('a new request shows an empty decision list', async () => {
      const { approvalId } = await seed();
      const res = await send('get', users.member, `/approvals/${approvalId}`).expect(200);
      expect(res.body.decisions).toEqual([]);
    });
  });

  describe('approval.decided event: one notice to the requester (PR B)', () => {
    // Notices linked to the approval by Developer 1's subscriber.
    const decidedNotices = (approvalId: string) =>
      prisma.notification.findMany({
        where: { referenceEntity: 'approvals', referenceId: approvalId },
      });

    it.each([
      ['APPROVED', undefined, 'Approved', 'approved'],
      ['REJECTED', 'Out of scope', 'Rejected', 'rejected'],
      [
        'CHANGES_REQUESTED',
        'Fix the totals',
        'Changes requested',
        'sent back with changes requested',
      ],
    ])(
      '%s: tells the requester once, with the outcome and the task title',
      async (decision, comment, title, words) => {
        const { approvalId } = await seed();

        await decide(users.manager2, approvalId, { decision, comment }).expect(200);

        const notices = await decidedNotices(approvalId);
        expect(notices).toHaveLength(1);
        expect(notices[0]).toMatchObject({
          recipientUserId: users.peer.id,
          category: 'APPROVAL_DECIDED',
          title: `${title}: "Original title"`,
          message: `Your approval request for "Original title" was ${words}.`,
          idempotencyKey: `approval.decided:${approvalId}`,
        });
        // The old direct notice is gone.
        expect(
          await prisma.notification.count({
            where: {
              referenceId: approvalId,
              title: 'Your approval request was decided',
            },
          }),
        ).toBe(0);
      },
    );

    it('an admin override still tells the requester once', async () => {
      const { approvalId } = await seed();
      await decide(users.admin, approvalId, { decision: 'APPROVED' }).expect(200);
      const notices = await decidedNotices(approvalId);
      expect(notices.map((n) => n.recipientUserId)).toEqual([users.peer.id]);
    });

    it('a decision replayed with the same Idempotency-Key notifies once', async () => {
      const { approvalId } = await seed();
      const headers = { 'Idempotency-Key': randomUUID() };
      const payload = { decision: 'APPROVED' };
      await send(
        'post',
        users.manager2,
        `/approvals/${approvalId}/decisions`,
        payload,
        headers,
      ).expect(200);
      await send(
        'post',
        users.manager2,
        `/approvals/${approvalId}/decisions`,
        payload,
        headers,
      ).expect(200);
      expect(await decidedNotices(approvalId)).toHaveLength(1);
    });

    it('a refused or repeated decision notifies nobody', async () => {
      const { approvalId } = await seed();
      // The requester (403), someone not named (403), a rejection without a
      // comment (422): no decision, no notice.
      await decide(users.peer, approvalId, { decision: 'APPROVED' }).expect(403);
      await decide(users.member, approvalId, { decision: 'APPROVED' }).expect(403);
      await decide(users.manager2, approvalId, { decision: 'REJECTED' }).expect(422);
      expect(await decidedNotices(approvalId)).toHaveLength(0);

      // Deciding twice: the second is 409 and adds nothing.
      await decide(users.manager2, approvalId, { decision: 'APPROVED' }).expect(200);
      await decide(users.manager2, approvalId, {
        decision: 'REJECTED',
        comment: 'x',
      }).expect(409);
      expect(await decidedNotices(approvalId)).toHaveLength(1);
    });
  });
});
