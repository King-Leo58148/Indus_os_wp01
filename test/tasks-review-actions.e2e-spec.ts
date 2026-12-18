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

describe('Tasks: reviews, complete, cancel and comment (e2e)', () => {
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
        name: 'Review actions',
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
  const reviewRows = (taskId: string) =>
    prisma.review.findMany({ where: { taskId }, orderBy: { createdAt: 'asc' } });
  const eventsOf = (id: string) =>
    prisma.activityEvent.findMany({ where: { entityId: id }, orderBy: { id: 'asc' } });
  const auditOf = (id: string) =>
    prisma.auditEvent.findMany({
      where: { affectedEntity: 'reviews', affectedRecordId: id },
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
      data: { name: 'Review actions test', slug: randomUUID() },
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

  // Reviews and their comments restrict deletes (matrix O-7), so they go first.
  afterAll(async () => {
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

  // A pending review of a fresh task, made through the API, with the reviewer chosen.
  const makeReview = async (
    reviewer: TestUser = users.peer,
    requester: TestUser = users.manager,
  ) => {
    const taskId = await makeTask();
    const res = await create(requester, taskId, body(reviewer)).expect(201);
    return { taskId, id: res.body.id as string };
  };
  const complete = (user: TestUser | null, id: string, payload: object) =>
    send('post', user, `/reviews/${id}/complete`, payload);
  const cancel = (user: TestUser | null, id: string, payload: object) =>
    send('post', user, `/reviews/${id}/cancel`, payload);
  const comment = (
    user: TestUser | null,
    id: string,
    payload: object,
    headers?: Record<string, string>,
  ) => send('post', user, `/reviews/${id}/comments`, payload, headers);
  const outcome = { status: 'PASSED', summary: 'Looks good to me' };
  const reviewRow = (id: string) => prisma.review.findUniqueOrThrow({ where: { id } });
  const eventTypes = async (taskId: string) =>
    (await eventsOf(taskId)).map((e) => e.eventType);

  describe('POST /reviews/{id}/complete', () => {
    it.each(['PASSED', 'FAILED', 'PASSED_WITH_NOTES'])(
      'lets the named reviewer record %s',
      async (status) => {
        const { id, taskId } = await makeReview(users.peer);
        const before = await prisma.task.findUniqueOrThrow({ where: { id: taskId } });

        const res = await complete(users.peer, id, {
          status,
          summary: '  Fine  ',
        }).expect(200);

        expect(res.body).toMatchObject({
          id,
          status,
          summary: 'Fine',
          completedBy: users.peer.id,
          completedAt: expect.any(String),
        });
        // Only the outcome is recorded: the task does not move.
        const after = await prisma.task.findUniqueOrThrow({ where: { id: taskId } });
        expect(after).toMatchObject({
          statusId: before.statusId,
          version: before.version,
        });
      },
    );

    it('records activity, an audit row and a notice for the requester', async () => {
      const { id, taskId } = await makeReview(users.peer, users.manager);

      await complete(users.peer, id, outcome).expect(200);

      const events = (await eventsOf(taskId)).filter(
        (e) => e.eventType === 'task.review_completed',
      );
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        actorId: users.peer.id,
        metadata: { reviewId: id, override: false },
      });
      const audit = (await auditOf(id)).filter(
        (a) => a.actionType === 'REVIEW_COMPLETED',
      );
      expect(audit).toHaveLength(1);
      expect(await noticesOf(users.manager.id, id)).toEqual([
        expect.objectContaining({
          category: 'PROJECT_UPDATE',
          title: 'A review was completed',
        }),
      ]);
    });

    it.each([
      ['member who is not the reviewer', () => users.member],
      ['manager who is not the reviewer', () => users.manager],
      ['project admin who is not the reviewer', () => users.projectAdmin],
      ['the requester', () => users.manager],
    ])('C4: refuses a %s with 403', async (_n, who) => {
      const { id } = await makeReview(users.peer, users.manager);

      await complete(who(), id, outcome).expect(403);

      expect((await reviewRow(id)).status).toBe('PENDING');
    });

    it('C4: lets an admin complete any review, audited as an override', async () => {
      const { id, taskId } = await makeReview(users.peer);

      const res = await complete(users.admin, id, outcome).expect(200);

      expect(res.body.completedBy).toBe(users.admin.id);
      expect((await auditOf(id)).map((a) => a.actionType)).toContain(
        'REVIEW_COMPLETED_OVERRIDE',
      );
      const event = (await eventsOf(taskId)).find(
        (e) => e.eventType === 'task.review_completed',
      );
      expect(event?.metadata).toMatchObject({ override: true });
    });

    it('refuses the named reviewer once they have become a viewer', async () => {
      const { id } = await makeReview(users.peer);
      await prisma.projectMember.update({
        where: { projectId_userId: { projectId, userId: users.peer.id } },
        data: { role: 'VIEWER' },
      });
      try {
        await complete(users.peer, id, outcome).expect(403);
      } finally {
        await prisma.projectMember.update({
          where: { projectId_userId: { projectId, userId: users.peer.id } },
          data: { role: 'MEMBER' },
        });
      }
    });

    it.each([
      ['a project viewer', () => users.projectViewer],
      ['a non-member', () => users.outsider],
      ['a member of another project', () => users.elsewhere],
    ])('refuses %s with 403', async (_n, who) => {
      const { id } = await makeReview();

      await complete(who(), id, outcome).expect(403);
    });

    it('a decided review never changes again (O-7)', async () => {
      const { id, taskId } = await makeReview();
      await complete(users.peer, id, outcome).expect(200);
      const decided = await reviewRow(id);

      for (const user of [users.peer, users.admin]) {
        const res = await complete(user, id, {
          status: 'FAILED',
          summary: 'Changed my mind',
        }).expect(409);
        expect(res.body.error).toBe('review_not_pending');
      }
      await cancel(users.manager, id, { reason: 'Too late' }).expect(409);

      expect(await reviewRow(id)).toEqual(decided);
      expect(await eventTypes(taskId)).toEqual([
        'task.review_requested',
        'task.review_completed',
      ]);
    });

    it('lets only one of two completions win', async () => {
      const { id, taskId } = await makeReview();

      const results = await Promise.all([
        complete(users.peer, id, outcome),
        complete(users.peer, id, { status: 'FAILED', summary: 'No' }),
      ]);

      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(
        (await eventsOf(taskId)).filter((e) => e.eventType === 'task.review_completed'),
      ).toHaveLength(1);
      expect(
        (await auditOf(id)).filter((a) => a.actionType.startsWith('REVIEW_COMPLETED')),
      ).toHaveLength(1);
    });

    it('answers 400 for a bad outcome or summary, and changes nothing', async () => {
      const { id } = await makeReview();

      for (const bad of [
        { summary: 'x' },
        { status: 'PASSED' },
        { status: 'PASSED', summary: '   ' },
        { status: 'PASSED', summary: 'x'.repeat(5001) },
        { status: 'PENDING', summary: 'x' },
        { status: 'CANCELLED', summary: 'x' },
        { status: 'passed', summary: 'x' },
        { ...outcome, completedBy: users.admin.id },
      ]) {
        await complete(users.peer, id, bad).expect(400);
      }
      expect((await reviewRow(id)).status).toBe('PENDING');
    });

    it('answers 404, 400 and 401 for a missing review, a bad id and no token', async () => {
      const { id } = await makeReview();

      await complete(users.admin, randomUUID(), outcome).expect(404);
      await complete(users.admin, 'nope', outcome).expect(400);
      await complete(null, id, outcome).expect(401);
    });

    it('answers 404 when the task was deleted', async () => {
      const { id, taskId } = await makeReview();
      await prisma.task.update({
        where: { id: taskId },
        data: { deletedAt: new Date() },
      });

      await complete(users.admin, id, outcome).expect(404);
    });
  });

  describe('POST /reviews/{id}/cancel', () => {
    it('lets the requester cancel a pending review, with a reason', async () => {
      const { id, taskId } = await makeReview(users.peer, users.member);

      const res = await cancel(users.member, id, { reason: '  Wrong person  ' }).expect(
        200,
      );

      expect(res.body).toMatchObject({
        status: 'CANCELLED',
        summary: 'Wrong person',
        completedBy: users.member.id,
      });
      const event = (await eventsOf(taskId)).find(
        (e) => e.eventType === 'task.review_cancelled',
      );
      expect(event).toMatchObject({
        actorId: users.member.id,
        metadata: { reviewId: id, reason: 'Wrong person', override: false },
      });
      expect((await auditOf(id)).map((a) => a.actionType)).toContain('REVIEW_CANCELLED');
      expect(
        (await noticesOf(users.peer.id, id)).filter(
          (n) => n.title === 'A review was cancelled',
        ),
      ).toHaveLength(1);
    });

    it.each([
      ['project admin', () => users.projectAdmin],
      ['admin', () => users.admin],
    ])(
      'lets a %s cancel someone else’s review, audited as an override',
      async (_n, who) => {
        const { id, taskId } = await makeReview(users.peer, users.member);

        await cancel(who(), id, { reason: 'Reassigning the work' }).expect(200);

        expect((await auditOf(id)).map((a) => a.actionType)).toContain(
          'REVIEW_CANCELLED_OVERRIDE',
        );
        const event = (await eventsOf(taskId)).find(
          (e) => e.eventType === 'task.review_cancelled',
        );
        expect(event?.metadata).toMatchObject({ override: true });
      },
    );

    it.each([
      ['another member', () => users.member],
      ['the reviewer', () => users.peer],
      ['an org manager who is only a project member', () => users.manager],
      ['a project viewer', () => users.projectViewer],
      ['an org viewer', () => users.orgViewer],
      ['a non-member', () => users.outsider],
      ['a member of another project', () => users.elsewhere],
    ])('refuses %s with 403', async (_n, who) => {
      const { id } = await makeReview(users.peer, users.projectAdmin);

      await cancel(who(), id, { reason: 'Because' }).expect(403);

      expect((await reviewRow(id)).status).toBe('PENDING');
    });

    it.each([{}, { reason: '' }, { reason: '   ' }])(
      'answers 422 for %j',
      async (payload) => {
        const { id } = await makeReview(users.peer, users.member);

        await cancel(users.member, id, payload).expect(422);

        expect((await reviewRow(id)).status).toBe('PENDING');
      },
    );

    it('answers 409 for a review that is decided or already cancelled', async () => {
      const done = await makeReview(users.peer, users.member);
      await complete(users.peer, done.id, outcome).expect(200);
      const again = await makeReview(users.peer, users.member);
      await cancel(users.member, again.id, { reason: 'First' }).expect(200);

      const first = await cancel(users.member, done.id, { reason: 'Late' }).expect(409);
      await cancel(users.member, again.id, { reason: 'Again' }).expect(409);
      await complete(users.peer, again.id, outcome).expect(409);

      expect(first.body.error).toBe('review_not_pending');
      expect((await reviewRow(done.id)).status).toBe('PASSED');
      expect((await reviewRow(again.id)).summary).toBe('First');
    });

    it('answers 404, 400, 401 for a missing review, a bad id and no token', async () => {
      const { id } = await makeReview();

      await cancel(users.admin, randomUUID(), { reason: 'x' }).expect(404);
      await cancel(users.admin, 'nope', { reason: 'x' }).expect(400);
      await cancel(null, id, { reason: 'x' }).expect(401);
    });

    it('lets a cancelled review be replaced by a new one for the same task (O-7)', async () => {
      const { id, taskId } = await makeReview(users.peer, users.member);
      await cancel(users.member, id, { reason: 'Wrong person' }).expect(200);

      await create(users.member, taskId, body(users.manager)).expect(201);

      expect(await reviewRows(taskId)).toHaveLength(2);
    });
  });

  describe('POST /reviews/{id}/comments', () => {
    it.each([
      ['member', () => users.member],
      ['the reviewer', () => users.peer],
      ['project admin', () => users.projectAdmin],
      ['manager', () => users.manager],
      ['admin', () => users.admin],
    ])('lets a %s comment', async (_n, who) => {
      const { id } = await makeReview(users.peer);

      const res = await comment(who(), id, { body: '  Please check section 2  ' }).expect(
        201,
      );

      expect(res.body).toMatchObject({
        reviewId: id,
        parentId: null,
        authorId: who().id,
        body: 'Please check section 2',
      });
    });

    it('records activity and tells the other side, not the author', async () => {
      const { id, taskId } = await makeReview(users.peer, users.manager);

      await comment(users.peer, id, { body: 'From the reviewer' }).expect(201);
      await comment(users.manager, id, { body: 'From the requester' }).expect(201);

      expect(
        (await eventTypes(taskId)).filter((t) => t === 'task.review_commented'),
      ).toHaveLength(2);
      const toManager = await noticesOf(users.manager.id, id);
      const toPeer = await noticesOf(users.peer.id, id);
      expect(toManager.filter((n) => n.title === 'New comment on a review')).toHaveLength(
        1,
      );
      expect(toPeer.filter((n) => n.title === 'New comment on a review')).toHaveLength(1);
    });

    it('threads replies, and refuses a parent from another review', async () => {
      const first = await makeReview();
      const second = await makeReview();
      const parent = await comment(users.member, first.id, { body: 'Question' }).expect(
        201,
      );

      const reply = await comment(users.peer, first.id, {
        body: 'Answer',
        parentId: parent.body.id,
      }).expect(201);
      expect(reply.body.parentId).toBe(parent.body.id);

      await comment(users.peer, second.id, {
        body: 'Wrong thread',
        parentId: parent.body.id,
      }).expect(400);
      await comment(users.peer, first.id, {
        body: 'Nowhere',
        parentId: randomUUID(),
      }).expect(400);
      await comment(users.peer, first.id, { body: 'Bad', parentId: 'nope' }).expect(400);
      expect(await prisma.reviewComment.count({ where: { reviewId: second.id } })).toBe(
        0,
      );
    });

    it('allows comments on a decided or cancelled review (temporary default)', async () => {
      const done = await makeReview();
      await complete(users.peer, done.id, outcome).expect(200);
      const gone = await makeReview(users.peer, users.member);
      await cancel(users.member, gone.id, { reason: 'x' }).expect(200);

      await comment(users.member, done.id, { body: 'Thanks' }).expect(201);
      await comment(users.peer, gone.id, { body: 'Noted' }).expect(201);
    });

    it.each([
      ['a project viewer', () => users.projectViewer],
      ['an org viewer', () => users.orgViewer],
      ['a non-member', () => users.outsider],
      ['a member of another project', () => users.elsewhere],
    ])('refuses %s with 403', async (_n, who) => {
      const { id } = await makeReview();

      await comment(who(), id, { body: 'Hello' }).expect(403);

      expect(await prisma.reviewComment.count({ where: { reviewId: id } })).toBe(0);
    });

    it('answers 400 for a bad body and 404, 400, 401 for a bad review or token', async () => {
      const { id } = await makeReview();

      await comment(users.member, id, {}).expect(400);
      await comment(users.member, id, { body: '   ' }).expect(400);
      await comment(users.member, id, { body: 'x'.repeat(5001) }).expect(400);
      await comment(users.member, id, { body: 'x', author: 'me' }).expect(400);
      await comment(users.member, randomUUID(), { body: 'x' }).expect(404);
      await comment(users.member, 'nope', { body: 'x' }).expect(400);
      await comment(null, id, { body: 'x' }).expect(401);
    });

    it('supports Idempotency-Key', async () => {
      const { id } = await makeReview();
      const headers = { 'Idempotency-Key': randomUUID() };

      const first = await comment(users.member, id, { body: 'Once' }, headers).expect(
        201,
      );
      const second = await comment(users.member, id, { body: 'Once' }, headers).expect(
        201,
      );
      await comment(users.member, id, { body: 'Different' }, headers).expect(409);
      await comment(
        users.member,
        id,
        { body: 'x' },
        { 'Idempotency-Key': 'k'.repeat(101) },
      ).expect(400);

      expect(second.body).toEqual(first.body);
      expect(await prisma.reviewComment.count({ where: { reviewId: id } })).toBe(1);
    });
  });

  describe('GET /reviews/{id}/comments', () => {
    it('lists oldest first, in pages', async () => {
      const { id } = await makeReview();
      const ids = [
        '00000000-0000-4000-8000-0000000000c1',
        '00000000-0000-4000-8000-0000000000c2',
        '00000000-0000-4000-8000-0000000000c3',
      ];
      for (const [n, commentId] of ids.entries()) {
        await prisma.reviewComment.create({
          data: {
            id: commentId,
            reviewId: id,
            authorId: users.member.id,
            body: `Comment ${n}`,
            createdAt: new Date(
              n === 2 ? '2026-12-01T10:01:00Z' : '2026-12-01T10:00:00Z',
            ),
          },
        });
      }

      const first = await send(
        'get',
        users.member,
        `/reviews/${id}/comments?limit=2`,
      ).expect(200);
      expect(first.body.data.map((c: { id: string }) => c.id)).toEqual([ids[0], ids[1]]);
      const second = await send(
        'get',
        users.member,
        `/reviews/${id}/comments?limit=2&cursor=${first.body.next_cursor}`,
      ).expect(200);
      expect(second.body.data.map((c: { id: string }) => c.id)).toEqual([ids[2]]);
      expect(second.body.next_cursor).toBeNull();
    });

    it('lets viewers read, and refuses non-members', async () => {
      const { id } = await makeReview();

      await send('get', users.projectViewer, `/reviews/${id}/comments`).expect(200);
      await send('get', users.orgViewer, `/reviews/${id}/comments`).expect(200);
      await send('get', users.outsider, `/reviews/${id}/comments`).expect(403);
      await send('get', users.elsewhere, `/reviews/${id}/comments`).expect(403);
      await send('get', null, `/reviews/${id}/comments`).expect(401);
      await send('get', users.admin, `/reviews/${randomUUID()}/comments`).expect(404);
    });

    it('answers 400 for a bad limit, or a cursor from another review', async () => {
      const first = await makeReview();
      const second = await makeReview();
      const other = await comment(users.member, second.id, { body: 'Elsewhere' }).expect(
        201,
      );
      const foreign = Buffer.from(JSON.stringify({ v: 1, id: other.body.id })).toString(
        'base64url',
      );

      await send('get', users.member, `/reviews/${first.id}/comments?limit=0`).expect(
        400,
      );
      await send(
        'get',
        users.member,
        `/reviews/${first.id}/comments?cursor=garbage`,
      ).expect(400);
      await send(
        'get',
        users.member,
        `/reviews/${first.id}/comments?cursor=${foreign}`,
      ).expect(400);
    });
  });
});
