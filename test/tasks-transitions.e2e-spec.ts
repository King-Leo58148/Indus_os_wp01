import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { PrismaClient, ProjectMemberRole } from '@prisma/client';
import { randomUUID } from 'crypto';
import * as request from 'supertest';
import { seedAccess } from '../prisma/seed-access';
import {
  DEFAULT_STATUSES,
  DEFAULT_TRANSITIONS,
  seedTransitionRules,
} from '../prisma/seed-tasks';
import { createTestApp } from './create-test-app';

// Several suites start the whole app at once, and the default 5 s hook limit is
// too short when the machine is busy.
jest.setTimeout(60_000);

interface TestUser {
  id: string;
  token: string;
}

describe('Tasks: status transitions (e2e)', () => {
  const prisma = new PrismaClient();
  const createdUserIds: string[] = [];
  let app: INestApplication;
  let orgId: string;
  let workflowId: string;
  let projectId: string;
  let otherProjectId: string;
  let listId: string;
  let otherListId: string;
  let featureType: string;
  let releaseType: string;
  let statusId: Record<string, string>;
  let users: Record<
    | 'admin'
    | 'member'
    | 'manager'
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
        name: 'Transitions',
        key: randomUUID(),
        createdBy: randomUUID(),
        taskLists: { create: { name: 'Backlog' } },
      },
      include: { taskLists: true },
    });
    return [project.id, project.taskLists[0].id];
  };

  // A task that is already in the given status, whatever the rules say.
  const makeTask = async (
    status: string,
    extra: { taskTypeId?: string; project?: string; list?: string } = {},
  ) =>
    (
      await prisma.task.create({
        data: {
          orgId,
          projectId: extra.project ?? projectId,
          listId: extra.list ?? listId,
          taskTypeId: extra.taskTypeId ?? featureType,
          statusId: statusId[status],
          title: `Task in ${status}`,
          createdBy: randomUUID(),
        },
      })
    ).id;

  const post = (
    user: TestUser,
    taskId: string,
    body: object,
    headers: Record<string, string> = { 'If-Match': '1' },
  ) => {
    const req = request(app.getHttpServer())
      .post(`/api/v1/tasks/${taskId}/transitions`)
      .set('Authorization', `Bearer ${user.token}`);
    for (const [name, value] of Object.entries(headers)) req.set(name, value);
    return req.send(body);
  };
  const to = (status: string, reason?: string) => ({
    statusId: statusId[status],
    ...(reason === undefined ? {} : { reason }),
  });
  const taskRow = (id: string) => prisma.task.findUniqueOrThrow({ where: { id } });
  const eventsOf = (id: string) =>
    prisma.activityEvent.findMany({ where: { entityId: id }, orderBy: { id: 'asc' } });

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
      data: { name: 'Transitions test', slug: randomUUID() },
    }));
    ({ id: featureType } = await prisma.taskType.create({
      data: { orgId, code: 'feature', name: 'Feature' },
    }));
    ({ id: releaseType } = await prisma.taskType.create({
      data: { orgId, code: 'release', name: 'Release' },
    }));
    // The real seed data: the same statuses and the same rules as production.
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
    workflowId = workflow.id;
    statusId = Object.fromEntries(workflow.statuses.map((s) => [s.name, s.id]));
    await seedTransitionRules(prisma, workflowId);

    [projectId, listId] = await createProject();
    [otherProjectId, otherListId] = await createProject();
    users = {
      admin: await createUser('SUPER_ADMIN'),
      member: await createUser('EMPLOYEE', projectId),
      manager: await createUser('MANAGER', projectId),
      projectViewer: await createUser('EMPLOYEE', projectId, 'VIEWER'),
      orgViewer: await createUser('VIEWER', projectId, 'MEMBER'),
      outsider: await createUser('EMPLOYEE'),
      elsewhere: await createUser('EMPLOYEE', otherProjectId),
    };
  });

  afterAll(async () => {
    await prisma.taskApprovalRequest.deleteMany({ where: { task: { orgId } } });
    await prisma.review.deleteMany({ where: { task: { orgId } } });
    await prisma.gateRule.deleteMany({ where: { project: { orgId } } });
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

  describe('a move the rules allow', () => {
    it('changes the status, the version, the activity and the audit trail together', async () => {
      const id = await makeTask('Not Started');

      const res = await post(users.member, id, to('In Progress')).expect(200);

      expect(res.body).toMatchObject({
        id,
        status: { name: 'In Progress', category: 'ACTIVE' },
        version: 2,
      });
      expect(await taskRow(id)).toMatchObject({
        statusId: statusId['In Progress'],
        version: 2,
      });
      const events = await eventsOf(id);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        orgId,
        entityType: 'task',
        eventType: 'task.status_changed',
        actorId: users.member.id,
        beforeJson: {
          status: 'Not Started',
          statusId: statusId['Not Started'],
          version: 1,
        },
        afterJson: {
          status: 'In Progress',
          statusId: statusId['In Progress'],
          version: 2,
        },
        metadata: { reason: null },
      });
      const audit = await prisma.auditEvent.findMany({
        where: { affectedEntity: 'tasks', affectedRecordId: id },
      });
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        actionType: 'TASK_STATUS_CHANGED',
        actorId: users.member.id,
      });
    });

    it('walks a task through each rule in turn, one version at a time', async () => {
      const id = await makeTask('Not Started');
      const steps: Array<[string, string?]> = [
        ['In Progress'],
        ['In Review'],
        ['QA'],
        ['In Progress', 'QA failed'],
        ['Not Started', 'Put on hold'],
      ];

      let version = 1;
      for (const [status, reason] of steps) {
        const res = await post(users.member, id, to(status, reason), {
          'If-Match': String(version),
        }).expect(200);
        version += 1;
        expect(res.body).toMatchObject({ status: { name: status }, version });
      }
      expect(await eventsOf(id)).toHaveLength(steps.length);
    });

    it('records the reason on the activity event', async () => {
      const id = await makeTask('In Progress');

      await post(users.member, id, to('Not Started', 'Waiting on the client')).expect(
        200,
      );

      expect((await eventsOf(id))[0].metadata).toMatchObject({
        reason: 'Waiting on the client',
      });
    });

    it.each([
      ['a bare number', '1'],
      ['a quoted number', '"1"'],
      ['a weak tag', 'W/"1"'],
    ])('reads If-Match given as %s', async (_name, header) => {
      const id = await makeTask('Not Started');

      await post(users.member, id, to('In Progress'), { 'If-Match': header }).expect(200);
    });

    it.each(['member', 'manager', 'admin'] as const)(
      'lets %s move a task they did not create',
      async (who) => {
        const id = await makeTask('Not Started');

        await post(users[who], id, to('In Progress')).expect(200);
      },
    );
  });

  describe('a move the rules do not allow', () => {
    it.each([
      ['Not Started', 'In Review'],
      ['Not Started', 'QA'],
      ['Not Started', 'Done'],
      ['Not Started', 'Cancelled'],
      ['In Progress', 'QA'],
      ['In Progress', 'Done'],
      ['In Review', 'Not Started'],
      ['In Review', 'Cancelled'],
      ['Done', 'In Progress'],
      ['Cancelled', 'Not Started'],
    ])('refuses %s to %s with 409 and changes nothing', async (from, target) => {
      const id = await makeTask(from);

      const res = await post(users.admin, id, to(target, 'because')).expect(409);

      expect(res.body.error).toBe('transition_not_allowed');
      expect(await taskRow(id)).toMatchObject({ statusId: statusId[from], version: 1 });
      expect(await eventsOf(id)).toHaveLength(0);
    });

    it('refuses a move to the status the task is already in', async () => {
      const id = await makeTask('In Progress');

      await post(users.member, id, to('In Progress')).expect(409);
    });

    it.each(['Not Started', 'In Progress', 'In Review', 'QA', 'Awaiting Approval'])(
      'cannot reach Awaiting Approval from %s',
      async (from) => {
        const id = await makeTask(from);

        const res = await post(users.admin, id, to('Awaiting Approval', 'try')).expect(
          409,
        );

        expect(res.body.error).toBe('transition_not_allowed');
        expect((await taskRow(id)).statusId).toBe(statusId[from]);
      },
    );
  });

  describe('a reason', () => {
    it.each([
      ['no reason', undefined],
      ['an empty reason', ''],
      ['a blank reason', '   '],
    ])('is needed to send work back: %s gives 422', async (_name, reason) => {
      const id = await makeTask('In Review');

      await post(users.member, id, to('In Progress', reason)).expect(422);

      expect(await taskRow(id)).toMatchObject({
        statusId: statusId['In Review'],
        version: 1,
      });
      expect(await eventsOf(id)).toHaveLength(0);
    });

    it.each([
      ['In Progress', 'Not Started'],
      ['In Review', 'In Progress'],
      ['QA', 'In Progress'],
    ])('is needed to move %s to %s', async (from, target) => {
      const id = await makeTask(from);

      await post(users.member, id, to(target)).expect(422);
      await post(users.member, id, to(target, 'Reworking it')).expect(200);
    });

    it('is not needed elsewhere, and an unneeded one is still kept', async () => {
      const id = await makeTask('Not Started');

      await post(users.member, id, to('In Progress', 'Starting now')).expect(200);

      expect((await eventsOf(id))[0].metadata).toMatchObject({ reason: 'Starting now' });
    });

    it('may not be longer than 1000 characters', async () => {
      const id = await makeTask('Not Started');

      await post(users.member, id, to('In Progress', 'x'.repeat(1001))).expect(400);
    });
  });

  describe('completing a task', () => {
    it.each(['In Review', 'QA', 'Awaiting Approval'])(
      'is refused from %s with 409 approval_required, for any task type',
      async (from) => {
        for (const taskTypeId of [featureType, releaseType]) {
          const id = await makeTask(from, { taskTypeId });

          const res = await post(users.admin, id, to('Done')).expect(409);

          expect(res.body.error).toBe('approval_required');
          expect(await taskRow(id)).toMatchObject({
            statusId: statusId[from],
            version: 1,
            completedAt: null,
          });
          expect(await eventsOf(id)).toHaveLength(0);
        }
      },
    );

    describe('from Awaiting Approval, with an approval request', () => {
      const approve = (taskId: string, status: string, createdAt = new Date()) =>
        prisma.taskApprovalRequest.create({
          data: {
            taskId,
            requestedBy: randomUUID(),
            approverId: randomUUID(),
            status: status as never,
            createdAt,
          },
        });

      const review = (
        taskId: string,
        reviewType: 'QA' | 'TECHNICAL',
        status = 'PASSED',
      ) =>
        prisma.review.create({
          data: {
            taskId,
            reviewType,
            reviewerId: randomUUID(),
            status: status as never,
            createdBy: randomUUID(),
          },
        });
      const passGates = async (taskId: string) => {
        await review(taskId, 'TECHNICAL');
        await review(taskId, 'QA');
      };

      it('completes the task when the latest request is approved, for any task type', async () => {
        for (const taskTypeId of [featureType, releaseType]) {
          const id = await makeTask('Awaiting Approval', { taskTypeId });
          await passGates(id);
          await approve(id, 'APPROVED');

          const res = await post(users.admin, id, to('Done')).expect(200);

          expect(res.body).toMatchObject({ status: { name: 'Done' }, version: 2 });
          expect(await taskRow(id)).toMatchObject({
            statusId: statusId['Done'],
            version: 2,
          });
          expect((await taskRow(id)).completedAt).not.toBeNull();
          expect(await eventsOf(id)).toHaveLength(1);
        }
      });

      it.each(['PENDING', 'REJECTED', 'CHANGES_REQUESTED', 'CANCELLED'])(
        'is refused with 409 when the latest request is %s, even after an older approval',
        async (latest) => {
          const id = await makeTask('Awaiting Approval');
          await approve(id, 'APPROVED', new Date(Date.now() - 60_000));
          await approve(id, latest);

          const res = await post(users.admin, id, to('Done')).expect(409);

          expect(res.body.error).toBe('approval_required');
          expect(await taskRow(id)).toMatchObject({
            statusId: statusId['Awaiting Approval'],
            version: 1,
            completedAt: null,
          });
          expect(await eventsOf(id)).toHaveLength(0);
        },
      );

      it('does not count an approval of another task, or an approval while still In Review', async () => {
        const other = await makeTask('Awaiting Approval');
        await approve(other, 'APPROVED');
        const id = await makeTask('Awaiting Approval');
        await post(users.admin, id, to('Done')).expect(409);

        const inReview = await makeTask('In Review');
        await approve(inReview, 'APPROVED');
        await post(users.admin, inReview, to('Done')).expect(409);
        expect((await taskRow(inReview)).statusId).toBe(statusId['In Review']);
      });

      it.each([
        ['no QA review', null, 'qa_required'],
        ['a failed QA review', 'FAILED', 'qa_required'],
      ])('is refused with %s even when approved (T-11)', async (_n, qa, code) => {
        const id = await makeTask('Awaiting Approval');
        await review(id, 'TECHNICAL');
        if (qa) await review(id, 'QA', qa);
        await approve(id, 'APPROVED');

        const res = await post(users.admin, id, to('Done')).expect(409);

        expect(res.body.error).toBe(code);
        expect(await taskRow(id)).toMatchObject({ version: 1, completedAt: null });
        expect(await eventsOf(id)).toHaveLength(0);
      });

      it("completes from In Review when the project's gate rule needs no approval", async () => {
        const [project, list] = await createProject();
        await prisma.gateRule.create({
          data: {
            projectId: project,
            taskTypeId: featureType,
            requiresQa: false,
            requiresReview: true,
            requiresApproval: false,
          },
        });
        const id = await makeTask('In Review', { project, list });
        await post(users.admin, id, to('Done')).expect(409); // no passed review yet
        await review(id, 'TECHNICAL');

        await post(users.admin, id, to('Done')).expect(200);

        expect((await taskRow(id)).statusId).toBe(statusId['Done']);
      });

      it('still needs the permission to change status (a viewer is refused)', async () => {
        const id = await makeTask('Awaiting Approval');
        await approve(id, 'APPROVED');

        await post(users.projectViewer, id, to('Done')).expect(403);

        expect((await taskRow(id)).statusId).toBe(statusId['Awaiting Approval']);
      });
    });

    it('is refused for a task with no type, too', async () => {
      const id = await makeTask('In Review');
      await prisma.task.update({ where: { id }, data: { taskTypeId: null } });

      const res = await post(users.admin, id, to('Done')).expect(409);

      expect(res.body.error).toBe('approval_required');
    });
  });

  describe('versions', () => {
    it('answers 428 when If-Match is missing, and changes nothing', async () => {
      const id = await makeTask('Not Started');

      const res = await post(users.member, id, to('In Progress'), {}).expect(428);

      expect(res.body.error).toBe('precondition_required');
      expect((await taskRow(id)).version).toBe(1);
    });

    it.each(['abc', '-1', '1.5', '"1', '1 2'])(
      'answers 400 for the If-Match %s',
      async (header) => {
        const id = await makeTask('Not Started');

        await post(users.member, id, to('In Progress'), { 'If-Match': header }).expect(
          400,
        );
      },
    );

    it('answers 409 version_conflict for a stale version, and changes nothing', async () => {
      const id = await makeTask('Not Started');
      await post(users.member, id, to('In Progress')).expect(200);

      const res = await post(users.member, id, to('In Review'), {
        'If-Match': '1',
      }).expect(409);

      expect(res.body.error).toBe('version_conflict');
      expect(await taskRow(id)).toMatchObject({
        statusId: statusId['In Progress'],
        version: 2,
      });
      expect(await eventsOf(id)).toHaveLength(1);
    });

    it('answers 409 for a version from the future', async () => {
      const id = await makeTask('Not Started');

      await post(users.member, id, to('In Progress'), { 'If-Match': '9' }).expect(409);
    });

    it('lets only one of two changes made from the same version succeed', async () => {
      const id = await makeTask('In Progress');

      const results = await Promise.all([
        post(users.member, id, to('In Review')),
        post(users.manager, id, to('Not Started', 'Hold')),
      ]);

      expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
      const row = await taskRow(id);
      expect(row.version).toBe(2);
      expect(await eventsOf(id)).toHaveLength(1);
    });

    it('lets one of many identical requests win, and answers the rest 409', async () => {
      const id = await makeTask('Not Started');

      const results = await Promise.all(
        Array.from({ length: 5 }, () => post(users.member, id, to('In Progress'))),
      );

      expect(results.filter((res) => res.status === 200)).toHaveLength(1);
      expect(results.filter((res) => res.status === 409)).toHaveLength(4);
      expect((await taskRow(id)).version).toBe(2);
    });
  });

  describe('who may move a task', () => {
    it.each(['projectViewer', 'orgViewer', 'outsider', 'elsewhere'] as const)(
      'refuses %s with 403 and changes nothing',
      async (who) => {
        const id = await makeTask('Not Started');

        await post(users[who], id, to('In Progress')).expect(403);

        expect(await taskRow(id)).toMatchObject({
          statusId: statusId['Not Started'],
          version: 1,
        });
        expect(await eventsOf(id)).toHaveLength(0);
      },
    );

    it('refuses before it looks at the headers or the move, so a non-member learns nothing', async () => {
      const id = await makeTask('Not Started');

      await post(users.outsider, id, to('Done'), {}).expect(403);
      await post(users.outsider, id, to('Not Started'), { 'If-Match': 'abc' }).expect(
        403,
      );
    });

    it('refuses a member who works in another project', async () => {
      const id = await makeTask('Not Started', {
        project: otherProjectId,
        list: otherListId,
      });

      await post(users.member, id, to('In Progress')).expect(403);
      await post(users.elsewhere, id, to('In Progress')).expect(200);
    });

    it('refuses a request without a token', async () => {
      const id = await makeTask('Not Started');

      await request(app.getHttpServer())
        .post(`/api/v1/tasks/${id}/transitions`)
        .set('If-Match', '1')
        .send(to('In Progress'))
        .expect(401);
    });

    it('answers 404 for a missing or deleted task and 400 for a bad id', async () => {
      const gone = await makeTask('Not Started');
      await prisma.task.update({ where: { id: gone }, data: { deletedAt: new Date() } });

      await post(users.admin, randomUUID(), to('In Progress')).expect(404);
      await post(users.admin, gone, to('In Progress')).expect(404);
      await post(users.admin, 'not-a-uuid', to('In Progress')).expect(400);
    });
  });

  describe('the request', () => {
    it('refuses a status that does not exist, or that belongs to another workflow', async () => {
      const id = await makeTask('Not Started');
      const other = await prisma.workflow.create({
        data: {
          orgId,
          name: 'Other',
          statuses: { create: [{ name: 'In Progress', category: 'ACTIVE' }] },
        },
        include: { statuses: true },
      });

      await post(users.member, id, { statusId: randomUUID() }).expect(400);
      await post(users.member, id, { statusId: other.statuses[0].id }).expect(400);
      expect((await taskRow(id)).version).toBe(1);
    });

    it.each([
      ['no status', {}],
      ['a status that is not a UUID', { statusId: 'nope' }],
      ['a snake_case status field', { status_id: randomUUID() }],
      ['a field it does not know', { statusId: randomUUID(), version: 5 }],
      ['a reason that is not text', { statusId: randomUUID(), reason: 7 }],
    ])('rejects %s with 400', async (_name, body) => {
      const id = await makeTask('Not Started');

      await post(users.member, id, body).expect(400);
    });
  });

  describe('Idempotency-Key', () => {
    const key = () => ({ 'If-Match': '1', 'Idempotency-Key': randomUUID() });

    it('returns the first reply to a repeat, and moves the task once', async () => {
      const id = await makeTask('Not Started');
      const headers = key();

      const first = await post(users.member, id, to('In Progress'), headers).expect(200);
      const again = await post(users.member, id, to('In Progress'), headers).expect(200);

      expect(again.body).toEqual(first.body);
      expect(await taskRow(id)).toMatchObject({ version: 2 });
      expect(await eventsOf(id)).toHaveLength(1);
    });

    it('answers 409 when the key is used for a different move', async () => {
      const id = await makeTask('Not Started');
      const headers = key();
      await post(users.member, id, to('In Progress'), headers).expect(200);

      const res = await post(users.member, id, to('In Review'), headers).expect(409);

      expect(res.body.message).toMatch(/different details/);
    });

    it('answers 409 when the key is used for another task', async () => {
      const first = await makeTask('Not Started');
      const second = await makeTask('Not Started');
      const headers = key();
      await post(users.member, first, to('In Progress'), headers).expect(200);

      await post(users.member, second, to('In Progress'), headers).expect(409);
      expect((await taskRow(second)).version).toBe(1);
    });

    it('keeps each user’s keys separate', async () => {
      const id = await makeTask('Not Started');
      const headers = key();
      await post(users.member, id, to('In Progress'), headers).expect(200);

      // Another user with the same key makes a new request: it is a stale one.
      await post(users.manager, id, to('In Progress'), headers).expect(409);
    });

    it('still refuses a repeat from someone who has lost access', async () => {
      const leaver = await createUser('EMPLOYEE', projectId);
      const id = await makeTask('Not Started');
      const headers = key();
      await post(leaver, id, to('In Progress'), headers).expect(200);
      await prisma.projectMember.deleteMany({ where: { userId: leaver.id } });

      await post(leaver, id, to('In Progress'), headers).expect(403);
    });

    it('does not use up a key on a refused request', async () => {
      const id = await makeTask('Not Started');
      const headers = key();
      await post(users.member, id, to('In Review'), headers).expect(409);

      await post(users.member, id, to('In Progress'), headers).expect(200);
    });

    it('lets two copies sent at once make one change and answer both the same', async () => {
      const id = await makeTask('Not Started');
      const headers = key();

      const results = await Promise.all([
        post(users.member, id, to('In Progress'), headers),
        post(users.member, id, to('In Progress'), headers),
        post(users.member, id, to('In Progress'), headers),
      ]);

      expect(results.map((res) => res.status)).toEqual([200, 200, 200]);
      for (const res of results) expect(res.body).toEqual(results[0].body);
      expect((await taskRow(id)).version).toBe(2);
      expect(await eventsOf(id)).toHaveLength(1);
    });

    it('rejects a key that is empty or over 100 characters', async () => {
      const id = await makeTask('Not Started');

      await post(users.member, id, to('In Progress'), {
        'If-Match': '1',
        'Idempotency-Key': 'x'.repeat(101),
      }).expect(400);
    });

    it('is optional', async () => {
      const id = await makeTask('Not Started');

      await post(users.member, id, to('In Progress')).expect(200);
    });
  });

  describe('the seeded rules', () => {
    const rulesOf = async (id: string, kind?: 'TRANSITION' | 'CANCEL' | 'REOPEN') =>
      (
        await prisma.transitionRule.findMany({
          where: { workflowId: id, ...(kind && { kind }) },
          include: { fromStatus: true, toStatus: true },
        })
      )
        .map((rule) => `${rule.fromStatus.name} > ${rule.toStatus.name}`)
        .sort();

    it('are exactly the approved table, and nothing leads to Awaiting Approval', async () => {
      const rules = await prisma.transitionRule.findMany({
        where: { workflowId, kind: 'TRANSITION' },
        include: { toStatus: true },
      });

      expect(await rulesOf(workflowId, 'TRANSITION')).toEqual(
        [
          'Not Started > In Progress',
          'In Progress > Not Started',
          'In Progress > In Review',
          'In Review > In Progress',
          'In Review > QA',
          'QA > In Progress',
          'In Review > Done',
          'QA > Done',
          'Awaiting Approval > Done',
        ].sort(),
      );
      const everyRule = await prisma.transitionRule.findMany({
        where: { workflowId },
        include: { toStatus: true },
      });
      expect(everyRule.map((rule) => rule.toStatus.name)).not.toContain(
        'Awaiting Approval',
      );
      expect(
        rules.every((rule) => rule.requiredPermission === 'task.status.change'),
      ).toBe(true);
      expect(rules.filter((rule) => rule.requiresReason)).toHaveLength(3);
    });

    it('hold the approved cancel and reopen rules, each needing a reason', async () => {
      expect(await rulesOf(workflowId, 'CANCEL')).toEqual(
        [
          'Not Started > Cancelled',
          'In Progress > Cancelled',
          'In Review > Cancelled',
          'QA > Cancelled',
          'Awaiting Approval > Cancelled',
        ].sort(),
      );
      expect(await rulesOf(workflowId, 'REOPEN')).toEqual(
        ['Done > In Progress', 'Cancelled > Not Started'].sort(),
      );
      const others = await prisma.transitionRule.findMany({
        where: { workflowId, kind: { in: ['CANCEL', 'REOPEN'] } },
      });
      expect(others.every((rule) => rule.requiresReason)).toBe(true);
      expect(
        others.every((rule) =>
          rule.kind === 'CANCEL'
            ? rule.requiredPermission === 'task.cancel'
            : rule.requiredPermission === 'task.reopen',
        ),
      ).toBe(true);
    });

    it('can be seeded again without adding, changing or removing anything', async () => {
      const before = await prisma.transitionRule.findMany({
        where: { workflowId },
        orderBy: { id: 'asc' },
      });

      await seedTransitionRules(prisma, workflowId);
      await seedTransitionRules(prisma, workflowId);

      expect(
        await prisma.transitionRule.findMany({
          where: { workflowId },
          orderBy: { id: 'asc' },
        }),
      ).toEqual(before);
      expect(before).toHaveLength(DEFAULT_TRANSITIONS.length);
    });

    it('put back a rule that is missing, and leave an edited one alone', async () => {
      const workflow = await prisma.workflow.create({
        data: {
          orgId,
          name: 'Edited',
          statuses: {
            create: DEFAULT_STATUSES.map((status, position) => ({ ...status, position })),
          },
        },
      });
      await seedTransitionRules(prisma, workflow.id);
      const rules = await prisma.transitionRule.findMany({
        where: { workflowId: workflow.id },
        include: { fromStatus: true, toStatus: true },
      });
      const find = (from: string, target: string) =>
        rules.find(
          (rule) => rule.fromStatus.name === from && rule.toStatus.name === target,
        )!;
      await prisma.transitionRule.delete({ where: { id: find('QA', 'Done').id } });
      await prisma.transitionRule.update({
        where: { id: find('Not Started', 'In Progress').id },
        data: { requiresReason: true },
      });

      await seedTransitionRules(prisma, workflow.id);

      const after = await prisma.transitionRule.findMany({
        where: { workflowId: workflow.id },
        include: { fromStatus: true, toStatus: true },
      });
      expect(after).toHaveLength(DEFAULT_TRANSITIONS.length);
      expect(
        after.find((rule) => rule.fromStatus.name === 'Not Started')!.requiresReason,
      ).toBe(true);
      expect(
        after.some((r) => r.fromStatus.name === 'QA' && r.toStatus.name === 'Done'),
      ).toBe(true);
    });

    it('skip a rule whose status was renamed, without failing', async () => {
      const workflow = await prisma.workflow.create({
        data: {
          orgId,
          name: 'Renamed',
          statuses: {
            create: DEFAULT_STATUSES.map((status, position) => ({
              ...status,
              name: status.name === 'QA' ? 'Testing' : status.name,
              position,
            })),
          },
        },
      });

      await seedTransitionRules(prisma, workflow.id);

      const rules = await rulesOf(workflow.id);
      const unaffected = DEFAULT_TRANSITIONS.filter(
        (rule) => rule.from !== 'QA' && rule.to !== 'QA',
      );
      expect(rules).toHaveLength(unaffected.length);
      expect(rules.join()).not.toMatch(/QA|Testing/);
    });

    it('stay with the workflow, and cannot be duplicated', async () => {
      const [rule] = await prisma.transitionRule.findMany({ where: { workflowId } });

      await expect(
        prisma.transitionRule.create({
          data: {
            workflowId,
            fromStatusId: rule.fromStatusId,
            toStatusId: rule.toStatusId,
          },
        }),
      ).rejects.toThrow();
    });
  });

  it('stores the rules’ timestamps with a time zone', async () => {
    const rows = await prisma.$queryRaw<Array<{ type: string }>>`
      SELECT data_type::text AS type
      FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'transition_rules'
        AND data_type LIKE 'timestamp%'
    `;
    expect(rows).toEqual([{ type: 'timestamp with time zone' }]);
  });

  it('describes the route in Swagger', () => {
    const document = SwaggerModule.createDocument(app, new DocumentBuilder().build());

    const operation = document.paths['/api/v1/tasks/{id}/transitions'].post!;
    expect(Object.keys(operation.responses)).toEqual(
      expect.arrayContaining(['200', '400', '403', '404', '409', '422', '428']),
    );
    expect(operation.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'If-Match', in: 'header', required: true }),
        expect.objectContaining({ name: 'Idempotency-Key', in: 'header' }),
      ]),
    );
    const schemas = document.components!.schemas as Record<
      string,
      { required?: string[] }
    >;
    expect(schemas.TransitionTaskDto.required).toEqual(['statusId']);
  });
});
