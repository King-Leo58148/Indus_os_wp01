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

describe('Tasks: gate rules (e2e)', () => {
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
      data: { name: 'Gate rules test', slug: randomUUID() },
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
    await prisma.taskApprovalRequest.deleteMany({ where: { task: { orgId } } });
    await prisma.gateRule.deleteMany({ where: { project: { orgId } } });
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

  const path = (project = projectId) => `/projects/${project}/gate-rules`;
  const put = (user: TestUser | null, rules: object[], project = projectId) => {
    const req = request(app.getHttpServer()).put(`/api/v1${path(project)}`);
    if (user) req.set('Authorization', `Bearer ${user.token}`);
    return req.send({ rules });
  };
  const rule = (extra: object = {}) => ({
    taskTypeId: featureType,
    requiresQa: false,
    requiresReview: true,
    requiresApproval: true,
    ...extra,
  });
  type Row = { taskTypeId: string; requiresQa: boolean; configured: boolean };
  const featureRow = (body: { data: Row[] }) =>
    body.data.find((r) => r.taskTypeId === featureType) as Row;

  describe('GET /projects/{id}/gate-rules', () => {
    it.each([
      ['member', () => users.member],
      ['project viewer', () => users.projectViewer],
      ['org viewer', () => users.orgViewer],
      ['admin', () => users.admin],
    ])('lets a %s read the effective rules, with defaults', async (_n, who) => {
      const res = await send('get', who(), path()).expect(200);

      expect(featureRow(res.body)).toMatchObject({
        taskTypeCode: 'feature',
        requiresQa: true,
        requiresReview: true,
        requiresApproval: true,
        configured: false,
      });
    });

    it('answers 403 outside the project, 401 without a token, 404 and 400 for bad ids', async () => {
      await send('get', users.outsider, path()).expect(403);
      await send('get', users.elsewhere, path()).expect(403);
      await send('get', null, path()).expect(401);
      await send('get', users.admin, path(randomUUID())).expect(404);
      await send('get', users.admin, '/projects/nope/gate-rules').expect(400);
    });
  });

  describe('PUT /projects/{id}/gate-rules', () => {
    it.each([
      ['manager', () => users.manager],
      ['admin', () => users.admin],
    ])('lets a %s replace the rules; audited, with activity', async (_n, who) => {
      const [project] = await createProject();
      // Project permissions come from membership; the admin needs none.
      await prisma.projectMember.create({
        data: { projectId: project, userId: users.manager.id, role: 'MEMBER' },
      });

      const res = await put(who(), [rule()], project).expect(200);

      expect(featureRow(res.body)).toMatchObject({ requiresQa: false, configured: true });
      const read = await send('get', users.admin, path(project)).expect(200);
      expect(featureRow(read.body)).toMatchObject({
        requiresQa: false,
        configured: true,
      });
      const audit = await prisma.auditEvent.findMany({
        where: { affectedEntity: 'projects', affectedRecordId: project },
      });
      expect(audit.map((a) => a.actionType)).toEqual(['GATE_RULES_REPLACED']);
      const events = await prisma.activityEvent.findMany({
        where: { entityId: project },
      });
      expect(events.map((e) => e.eventType)).toEqual(['project.gate_rules_replaced']);
    });

    it.each([
      ['project admin (matrix OQ-1)', () => users.projectAdmin],
      ['member', () => users.member],
      ['viewer', () => users.projectViewer],
      ['outsider', () => users.outsider],
    ])('refuses a %s with 403 and changes nothing', async (_n, who) => {
      const [project] = await createProject();
      await put(who(), [rule()], project).expect(403);

      expect(await prisma.gateRule.count({ where: { projectId: project } })).toBe(0);
    });

    it('replaces the whole set: types left out go back to the defaults', async () => {
      const [project] = await createProject();
      await put(users.admin, [rule()], project).expect(200);

      const res = await put(users.admin, [], project).expect(200);

      expect(featureRow(res.body)).toMatchObject({ requiresQa: true, configured: false });
      expect(await prisma.gateRule.count({ where: { projectId: project } })).toBe(0);
    });

    it.each([
      ['a duplicate type', [rule(), rule()]],
      ['an unknown type', [rule({ taskTypeId: randomUUID() })]],
      [
        'both approver fields',
        [rule({ approverUserId: randomUUID(), approverRole: 'MANAGER' })],
      ],
      ['an approver who is not a member', [rule({ approverUserId: randomUUID() })]],
      ['an unknown approver role', [rule({ approverRole: 'NO_SUCH_ROLE' })]],
      ['a missing flag', [{ taskTypeId: randomUUID(), requiresQa: true }]],
      ['an unknown field', [rule({ extra: 1 })]],
    ])('answers 400 for %s and changes nothing', async (_n, rules) => {
      const [project] = await createProject();
      await put(users.admin, rules, project).expect(400);

      expect(await prisma.gateRule.count({ where: { projectId: project } })).toBe(0);
    });

    it('refuses a viewer as the named approver', async () => {
      await put(users.admin, [rule({ approverUserId: users.projectViewer.id })]).expect(
        400,
      );
    });
  });

  describe('the approver named by a gate rule', () => {
    const FUTURE = () => new Date(Date.now() + 7 * 86_400_000).toISOString();
    const requestOn = (taskId: string, approverId: string) =>
      send('post', users.member, `/tasks/${taskId}/approvals`, {
        approverId,
        dueAt: FUTURE(),
      });

    it('accepts only the named user, who needs no manager role', async () => {
      await put(users.admin, [rule({ approverUserId: users.projectAdmin.id })]).expect(
        200,
      );
      try {
        const taskId = await makeTask({ reviewerId: users.peer.id });
        await requestOn(taskId, users.manager2.id).expect(422);

        await requestOn(taskId, users.projectAdmin.id).expect(201);
      } finally {
        await put(users.admin, []).expect(200);
      }
    });

    it("asks for the rule's role instead of MANAGER", async () => {
      await put(users.admin, [rule({ approverRole: 'SUPER_ADMIN' })]).expect(200);
      try {
        const taskId = await makeTask({ reviewerId: users.peer.id });
        const res = await requestOn(taskId, users.manager2.id).expect(400);
        expect(res.body.message).toMatch(/SUPER_ADMIN role/);
      } finally {
        await put(users.admin, []).expect(200);
      }
    });
  });
});
