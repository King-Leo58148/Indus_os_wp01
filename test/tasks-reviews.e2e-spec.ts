import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaClient, ProjectMemberRole, ReviewStatus } from '@prisma/client';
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

describe('Tasks: reviews, create and read (e2e)', () => {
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
        name: 'Reviews',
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
  // Rows made straight in the database, with fixed times, for ordering tests.
  const seedReview = (
    taskId: string,
    createdAt: string,
    extra: { id?: string; reviewerId?: string; status?: ReviewStatus } = {},
  ) =>
    prisma.review.create({
      data: {
        ...(extra.id ? { id: extra.id } : {}),
        taskId,
        reviewType: 'TECHNICAL',
        reviewerId: extra.reviewerId ?? users.peer.id,
        status: extra.status ?? 'PENDING',
        createdBy: users.admin.id,
        createdAt: new Date(createdAt),
      },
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
      data: { name: 'Reviews test', slug: randomUUID() },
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

  describe('create: who may', () => {
    it.each([
      ['member', () => users.member],
      ['project admin', () => users.projectAdmin],
      ['manager', () => users.manager],
      ['admin', () => users.admin],
    ])('lets a %s request a review', async (_n, who) => {
      const id = await makeTask();

      const res = await create(who(), id, body(users.peer)).expect(201);

      expect(res.body).toMatchObject({
        taskId: id,
        reviewType: 'TECHNICAL',
        reviewerId: users.peer.id,
        status: 'PENDING',
        summary: null,
        createdBy: who().id,
        completedAt: null,
        completedBy: null,
      });
      expect(await reviewRows(id)).toHaveLength(1);
    });

    it('records the activity event, the audit row and notifies the reviewer', async () => {
      const id = await makeTask();

      const res = await create(users.member, id, body(users.peer, 'SECURITY')).expect(
        201,
      );

      const events = await eventsOf(id);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        orgId,
        entityType: 'task',
        eventType: 'task.review_requested',
        actorId: users.member.id,
        metadata: { reviewId: res.body.id },
      });
      const audit = await auditOf(res.body.id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        actionType: 'REVIEW_CREATED',
        actorId: users.member.id,
      });
      expect(await noticesOf(users.peer.id, res.body.id)).toEqual([
        expect.objectContaining({ category: 'REVIEW_REQUEST' }),
      ]);
    });

    it('does not notify someone who asked for their own review', async () => {
      const id = await makeTask();

      const res = await create(users.manager, id, body(users.manager)).expect(201);

      expect(await noticesOf(users.manager.id, res.body.id)).toHaveLength(0);
    });

    it.each(['TECHNICAL', 'QA', 'DESIGN', 'SECURITY'])(
      'accepts the type %s',
      async (type) => {
        const id = await makeTask();

        const res = await create(users.member, id, body(users.peer, type)).expect(201);

        expect(res.body.reviewType).toBe(type);
      },
    );

    it('allows several reviews of one task, including two of the same type', async () => {
      const id = await makeTask();

      await create(users.member, id, body(users.peer)).expect(201);
      await create(users.member, id, body(users.peer)).expect(201);

      expect(await reviewRows(id)).toHaveLength(2);
    });

    it('allows the task’s own reviewer and a review of a closed task', async () => {
      const id = await makeTask({ status: 'Done' });

      await create(users.member, id, body(users.manager)).expect(201);
    });

    it.each([
      ['project viewer', () => users.projectViewer],
      ['org viewer', () => users.orgViewer],
      ['non-member', () => users.outsider],
      ['member of another project', () => users.elsewhere],
    ])('refuses a %s with 403 and writes nothing', async (_n, who) => {
      const id = await makeTask();

      await create(who(), id, body(users.peer)).expect(403);

      expect(await reviewRows(id)).toHaveLength(0);
      expect(await eventsOf(id)).toHaveLength(0);
    });

    it('answers 401 without a token', async () => {
      const id = await makeTask();

      await create(null, id, body(users.peer)).expect(401);
    });

    it('answers 404 for a task that does not exist or was deleted', async () => {
      await create(users.admin, randomUUID(), body(users.peer)).expect(404);
      const id = await makeTask();
      await prisma.task.update({ where: { id }, data: { deletedAt: new Date() } });
      await create(users.admin, id, body(users.peer)).expect(404);
    });

    it('answers 400 for an id that is not a UUID', async () => {
      await create(users.admin, 'nope', body(users.peer)).expect(400);
    });
  });

  describe('create: who the reviewer may be', () => {
    it('answers 422 when the reviewer is the assignee', async () => {
      const id = await makeTask({ assigneeId: users.member.id });

      const res = await create(users.manager, id, body(users.member)).expect(422);

      expect(res.body.message).toMatch(/assignee/);
      expect(await reviewRows(id)).toHaveLength(0);
    });

    it.each([
      ['not in the project', () => users.outsider, /member/],
      ['in another project', () => users.elsewhere, /member/],
      ['a project viewer', () => users.projectViewer, /viewer/],
      ['an organization viewer', () => users.orgViewer, /viewer/],
    ])('answers 400 when the reviewer is %s', async (_n, who, message) => {
      const id = await makeTask();

      const res = await create(users.manager, id, body(who())).expect(400);

      expect(res.body.message).toMatch(message);
      expect(await reviewRows(id)).toHaveLength(0);
    });

    it('answers 400 for a user who does not exist and for bad input', async () => {
      const id = await makeTask();

      await create(users.manager, id, {
        reviewType: 'TECHNICAL',
        reviewerId: randomUUID(),
      }).expect(400);
      await create(users.manager, id, {
        reviewType: 'TECHNICAL',
        reviewerId: 'x',
      }).expect(400);
      // The code's enum values are upper case (like priority), not document 03's.
      await create(users.manager, id, {
        reviewType: 'technical',
        reviewerId: users.peer.id,
      }).expect(400);
      await create(users.manager, id, { reviewType: 'TECHNICAL' }).expect(400);
      await create(users.manager, id, { reviewerId: users.peer.id }).expect(400);
      await create(users.manager, id, body(users.peer, 'PERFORMANCE')).expect(400);
      await create(users.manager, id, { ...body(users.peer), status: 'PASSED' }).expect(
        400,
      );
    });
  });

  describe('create: Idempotency-Key', () => {
    it('returns the same review for the same key and details', async () => {
      const id = await makeTask();
      const headers = { 'Idempotency-Key': randomUUID() };

      const first = await create(users.member, id, body(users.peer), headers).expect(201);
      const second = await create(users.member, id, body(users.peer), headers).expect(
        201,
      );

      expect(second.body).toEqual(first.body);
      expect(await reviewRows(id)).toHaveLength(1);
      expect(await eventsOf(id)).toHaveLength(1);
    });

    it('answers 409 when the key is reused with other details', async () => {
      const id = await makeTask();
      const headers = { 'Idempotency-Key': randomUUID() };
      await create(users.member, id, body(users.peer), headers).expect(201);

      await create(users.member, id, body(users.peer, 'QA'), headers).expect(409);
      await create(users.member, await makeTask(), body(users.peer), headers).expect(409);

      expect(await reviewRows(id)).toHaveLength(1);
    });

    it('treats the same key from two users as two requests', async () => {
      const id = await makeTask();
      const headers = { 'Idempotency-Key': randomUUID() };

      await create(users.member, id, body(users.peer), headers).expect(201);
      await create(users.manager, id, body(users.peer), headers).expect(201);

      expect(await reviewRows(id)).toHaveLength(2);
    });

    it('still checks permission before replaying', async () => {
      const id = await makeTask();
      const headers = { 'Idempotency-Key': randomUUID() };
      await create(users.member, id, body(users.peer), headers).expect(201);
      await prisma.projectMember.update({
        where: { projectId_userId: { projectId, userId: users.member.id } },
        data: { role: 'VIEWER' },
      });

      try {
        await create(users.member, id, body(users.peer), headers).expect(403);
      } finally {
        await prisma.projectMember.update({
          where: { projectId_userId: { projectId, userId: users.member.id } },
          data: { role: 'MEMBER' },
        });
      }
    });

    it('answers 400 for a key longer than 100 characters', async () => {
      const id = await makeTask();

      await create(users.member, id, body(users.peer), {
        'Idempotency-Key': 'k'.repeat(101),
      }).expect(400);
    });

    it('makes one review when two copies arrive together', async () => {
      const id = await makeTask();
      const headers = { 'Idempotency-Key': randomUUID() };

      const results = await Promise.all([
        create(users.member, id, body(users.peer), headers),
        create(users.member, id, body(users.peer), headers),
      ]);

      expect(results.map((r) => r.status)).toEqual([201, 201]);
      expect(results[0].body.id).toBe(results[1].body.id);
      expect(await reviewRows(id)).toHaveLength(1);
    });
  });

  describe('GET /reviews/{id}', () => {
    it.each([
      ['member', () => users.member],
      ['project viewer', () => users.projectViewer],
      ['org viewer', () => users.orgViewer],
      ['admin', () => users.admin],
    ])('lets a %s read a review', async (_n, who) => {
      const id = await makeTask();
      const review = await seedReview(id, '2026-12-01T10:00:00Z');

      const res = await send('get', who(), `/reviews/${review.id}`).expect(200);

      expect(res.body).toMatchObject({
        id: review.id,
        taskId: id,
        status: 'PENDING',
        createdAt: '2026-12-01T10:00:00.000Z',
      });
    });

    it.each([
      ['non-member', () => users.outsider],
      ['member of another project', () => users.elsewhere],
    ])('refuses a %s with 403', async (_n, who) => {
      const review = await seedReview(await makeTask(), '2026-12-01T10:00:00Z');

      await send('get', who(), `/reviews/${review.id}`).expect(403);
    });

    it('answers 404 for a missing review or one on a deleted task, 400 for a bad id, 401 without a token', async () => {
      const id = await makeTask();
      const review = await seedReview(id, '2026-12-01T10:00:00Z');
      await send('get', users.admin, `/reviews/${randomUUID()}`).expect(404);
      await send('get', users.admin, '/reviews/nope').expect(400);
      await send('get', null, `/reviews/${review.id}`).expect(401);
      await prisma.task.update({ where: { id }, data: { deletedAt: new Date() } });
      await send('get', users.admin, `/reviews/${review.id}`).expect(404);
    });

    it('shows a cancelled review as cancelled', async () => {
      const review = await seedReview(await makeTask(), '2026-12-01T10:00:00Z', {
        status: 'CANCELLED',
      });

      const res = await send('get', users.member, `/reviews/${review.id}`).expect(200);

      expect(res.body.status).toBe('CANCELLED');
    });
  });

  describe('GET /tasks/{id}/reviews', () => {
    it('lists the task’s reviews newest first, breaking ties by id, in pages', async () => {
      const id = await makeTask();
      const other = await makeTask();
      const ids = [
        '00000000-0000-4000-8000-0000000000a1',
        '00000000-0000-4000-8000-0000000000a2',
        '00000000-0000-4000-8000-0000000000a3',
        '00000000-0000-4000-8000-0000000000a4',
        '00000000-0000-4000-8000-0000000000a5',
      ];
      await seedReview(id, '2026-12-01T10:00:00Z', { id: ids[0] });
      await seedReview(id, '2026-12-02T10:00:00Z', { id: ids[1] });
      await seedReview(id, '2026-12-02T10:00:00Z', { id: ids[2] });
      await seedReview(id, '2026-12-03T10:00:00Z', { id: ids[3] });
      await seedReview(other, '2026-12-04T10:00:00Z', { id: ids[4] });

      const first = await send(
        'get',
        users.member,
        `/tasks/${id}/reviews?limit=3`,
      ).expect(200);
      expect(first.body.data.map((r: { id: string }) => r.id)).toEqual([
        ids[3],
        ids[2],
        ids[1],
      ]);
      expect(first.body.next_cursor).toEqual(expect.any(String));

      const second = await send(
        'get',
        users.member,
        `/tasks/${id}/reviews?limit=3&cursor=${first.body.next_cursor}`,
      ).expect(200);
      expect(second.body.data.map((r: { id: string }) => r.id)).toEqual([ids[0]]);
      expect(second.body.next_cursor).toBeNull();
    });

    it('returns an empty list for a task with no reviews', async () => {
      const res = await send(
        'get',
        users.member,
        `/tasks/${await makeTask()}/reviews`,
      ).expect(200);

      expect(res.body).toEqual({ data: [], next_cursor: null });
    });

    it('lets viewers read, and refuses non-members', async () => {
      const id = await makeTask();

      await send('get', users.projectViewer, `/tasks/${id}/reviews`).expect(200);
      await send('get', users.orgViewer, `/tasks/${id}/reviews`).expect(200);
      await send('get', users.outsider, `/tasks/${id}/reviews`).expect(403);
      await send('get', users.elsewhere, `/tasks/${id}/reviews`).expect(403);
      await send('get', null, `/tasks/${id}/reviews`).expect(401);
    });

    it('answers 404 for a missing or deleted task', async () => {
      await send('get', users.admin, `/tasks/${randomUUID()}/reviews`).expect(404);
      const id = await makeTask();
      await prisma.task.update({ where: { id }, data: { deletedAt: new Date() } });
      await send('get', users.admin, `/tasks/${id}/reviews`).expect(404);
    });

    it('answers 400 for a bad limit or cursor, or a cursor from another task', async () => {
      const id = await makeTask();
      const other = await seedReview(await makeTask(), '2026-12-01T10:00:00Z');
      const foreign = Buffer.from(JSON.stringify({ v: 1, id: other.id })).toString(
        'base64url',
      );

      await send('get', users.member, `/tasks/${id}/reviews?limit=0`).expect(400);
      await send('get', users.member, `/tasks/${id}/reviews?limit=101`).expect(400);
      await send('get', users.member, `/tasks/${id}/reviews?cursor=garbage`).expect(400);
      await send('get', users.member, `/tasks/${id}/reviews?cursor=${foreign}`).expect(
        400,
      );
    });
  });

  describe('GET /reviews', () => {
    it('lists only reviews in projects the caller can read, newest first', async () => {
      // A reviewer only this test uses: an admin sees every review in the
      // database, and other suites add reviews at the same time, so the admin's
      // checks are filtered to this test's own reviews.
      const solo = await createUser('EMPLOYEE');
      const mine = await seedReview(await makeTask(), '2026-12-05T10:00:00Z', {
        reviewerId: solo.id,
      });
      const theirs = await seedReview(
        await makeTask({
          project: otherProjectId,
          list: otherListId,
          assigneeId: null,
          reviewerId: null,
        }),
        '2026-12-06T10:00:00Z',
        { reviewerId: solo.id },
      );

      const asMember = await send('get', users.member, '/reviews?limit=100').expect(200);
      const asElsewhere = await send('get', users.elsewhere, '/reviews?limit=100').expect(
        200,
      );
      const asAdmin = await send(
        'get',
        users.admin,
        `/reviews?reviewerId=${solo.id}&limit=100`,
      ).expect(200);
      const asOutsider = await send('get', users.outsider, '/reviews').expect(200);

      const idsOf = (res: { body: { data: { id: string }[] } }) =>
        res.body.data.map((r) => r.id);
      expect(idsOf(asMember)).toContain(mine.id);
      expect(idsOf(asMember)).not.toContain(theirs.id);
      expect(idsOf(asElsewhere)).toContain(theirs.id);
      expect(idsOf(asElsewhere)).not.toContain(mine.id);
      // Both projects, newest first.
      expect(idsOf(asAdmin)).toEqual([theirs.id, mine.id]);
      const asMemberFiltered = await send(
        'get',
        users.member,
        `/reviews?reviewerId=${solo.id}&limit=100`,
      ).expect(200);
      expect(idsOf(asMemberFiltered)).toEqual([mine.id]);
      expect(asOutsider.body).toEqual({ data: [], next_cursor: null });
      await send('get', null, '/reviews').expect(401);
    });

    it('filters by reviewerId and status, and combines them', async () => {
      const id = await makeTask();
      const a = await seedReview(id, '2026-12-07T10:00:00Z', {
        reviewerId: users.manager.id,
      });
      const b = await seedReview(id, '2026-12-07T11:00:00Z', {
        reviewerId: users.manager.id,
        status: 'PASSED',
      });
      const c = await seedReview(id, '2026-12-07T12:00:00Z', {
        reviewerId: users.peer.id,
        status: 'CANCELLED',
      });
      const ids = async (query: string) =>
        (
          await send('get', users.admin, `/reviews?${query}&limit=100`).expect(200)
        ).body.data
          .map((r: { id: string }) => r.id)
          .filter((x: string) => [a.id, b.id, c.id].includes(x));

      expect(await ids(`reviewerId=${users.manager.id}`)).toEqual([b.id, a.id]);
      expect(await ids('status=PASSED')).toEqual([b.id]);
      expect(await ids('status=CANCELLED')).toEqual([c.id]);
      expect(await ids(`reviewerId=${users.manager.id}&status=PENDING`)).toEqual([a.id]);
    });

    it('a filter naming another project’s reviewer cannot reveal its reviews', async () => {
      const theirs = await seedReview(
        await makeTask({
          project: otherProjectId,
          list: otherListId,
          assigneeId: null,
          reviewerId: null,
        }),
        '2026-12-08T10:00:00Z',
        { reviewerId: users.elsewhere.id },
      );

      const res = await send(
        'get',
        users.member,
        `/reviews?reviewerId=${users.elsewhere.id}`,
      ).expect(200);

      expect(res.body.data.map((r: { id: string }) => r.id)).not.toContain(theirs.id);
    });

    it('leaves out reviews of deleted tasks', async () => {
      // Filtered to a reviewer only this test uses, so the check cannot pass
      // just because the review fell off the first page.
      const solo = await createUser('EMPLOYEE');
      const id = await makeTask();
      const review = await seedReview(id, '2026-12-09T10:00:00Z', {
        reviewerId: solo.id,
      });
      const path = `/reviews?reviewerId=${solo.id}&limit=100`;
      const before = await send('get', users.admin, path).expect(200);
      expect(before.body.data.map((r: { id: string }) => r.id)).toEqual([review.id]);

      await prisma.task.update({ where: { id }, data: { deletedAt: new Date() } });

      const res = await send('get', users.admin, path).expect(200);
      expect(res.body.data).toEqual([]);
    });

    it('pages through everything the caller can read exactly once', async () => {
      const id = await makeTask();
      for (let n = 0; n < 5; n++) {
        await seedReview(id, `2026-12-10T10:0${n}:00Z`, {
          reviewerId: users.projectAdmin.id,
        });
      }
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const res = await send(
          'get',
          users.member,
          `/reviews?reviewerId=${users.projectAdmin.id}&limit=2${cursor ? `&cursor=${cursor}` : ''}`,
        ).expect(200);
        seen.push(...res.body.data.map((r: { id: string }) => r.id));
        cursor = res.body.next_cursor;
      } while (cursor);

      expect(seen).toHaveLength(5);
      expect(new Set(seen).size).toBe(5);
    });

    it('answers 400 for a bad filter, limit or cursor, and for a cursor it cannot read', async () => {
      const theirs = await seedReview(
        await makeTask({
          project: otherProjectId,
          list: otherListId,
          assigneeId: null,
          reviewerId: null,
        }),
        '2026-12-11T10:00:00Z',
      );
      const foreign = Buffer.from(JSON.stringify({ v: 1, id: theirs.id })).toString(
        'base64url',
      );

      await send('get', users.member, '/reviews?status=DONE').expect(400);
      await send('get', users.member, '/reviews?reviewerId=x').expect(400);
      await send('get', users.member, '/reviews?limit=0').expect(400);
      await send('get', users.member, '/reviews?cursor=garbage').expect(400);
      await send('get', users.member, `/reviews?cursor=${foreign}`).expect(400);
    });
  });

  describe('records are not deleted (matrix O-7)', () => {
    it('refuses to delete a task that has reviews', async () => {
      const id = await makeTask();
      await seedReview(id, '2026-12-12T10:00:00Z');

      await expect(prisma.task.delete({ where: { id } })).rejects.toThrow();
      expect(await prisma.task.findUnique({ where: { id } })).not.toBeNull();
    });

    it('refuses to delete a review that has comments, or a comment that has replies', async () => {
      const review = await seedReview(await makeTask(), '2026-12-12T11:00:00Z');
      const parent = await prisma.reviewComment.create({
        data: { reviewId: review.id, authorId: users.peer.id, body: 'First' },
      });
      await prisma.reviewComment.create({
        data: {
          reviewId: review.id,
          parentId: parent.id,
          authorId: users.member.id,
          body: 'Reply',
        },
      });

      await expect(prisma.review.delete({ where: { id: review.id } })).rejects.toThrow();
      await expect(
        prisma.reviewComment.delete({ where: { id: parent.id } }),
      ).rejects.toThrow();
    });
  });
});
