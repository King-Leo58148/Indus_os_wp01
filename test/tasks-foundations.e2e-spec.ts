import { PrismaClient, StatusCategory } from '@prisma/client';
import { randomUUID } from 'crypto';
import {
  DEFAULT_STATUSES,
  DEFAULT_TRANSITIONS,
  DEFAULT_WORKFLOW_NAME,
  ORGANIZATION,
  seedTasks,
} from '../prisma/seed-tasks';

// Several suites start the whole app at once, and the default 5 s hook limit is
// too short when the machine is busy.
jest.setTimeout(60_000);

const TABLES = [
  'organizations',
  'projects',
  'project_members',
  'task_lists',
  'task_types',
  'workflows',
  'statuses',
];

describe('Tasks foundations (e2e)', () => {
  const prisma = new PrismaClient();
  let orgId: string;

  const defaultWorkflows = () =>
    prisma.workflow.findMany({
      where: { orgId, isDefault: true, taskTypeId: null },
      include: { statuses: { orderBy: { position: 'asc' } } },
    });

  const createProject = (key: string = randomUUID()) =>
    prisma.project.create({
      data: { orgId, name: 'Test', key, createdBy: randomUUID() },
    });

  beforeAll(async () => {
    await seedTasks(prisma);
    ({ id: orgId } = await prisma.organization.findUniqueOrThrow({
      where: { slug: ORGANIZATION.slug },
    }));
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('seeds one organization with the Feature, Bug, Task and Release types', async () => {
    expect(await prisma.organization.count({ where: { slug: ORGANIZATION.slug } })).toBe(
      1,
    );
    const types = await prisma.taskType.findMany({
      where: { orgId },
      orderBy: { code: 'asc' },
    });
    expect(types.map((t) => t.name)).toEqual(['Bug', 'Feature', 'Release', 'Task']);
  });

  it('treats the organization slug as case-insensitive', async () => {
    const slug = ORGANIZATION.slug.toUpperCase();

    const found = await prisma.organization.findUnique({ where: { slug } });
    expect(found?.id).toBe(orgId);
    await expect(
      prisma.organization.create({ data: { name: 'Other', slug } }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('seeds one default workflow with exactly one initial status', async () => {
    const workflows = await defaultWorkflows();
    expect(workflows).toHaveLength(1);
    expect(workflows[0].name).toBe(DEFAULT_WORKFLOW_NAME);

    const { statuses } = workflows[0];
    expect(statuses.map((s) => s.name)).toEqual(DEFAULT_STATUSES.map((s) => s.name));
    expect(statuses.filter((s) => s.isInitial).map((s) => s.name)).toEqual([
      'Not Started',
    ]);
    expect(statuses.filter((s) => s.isApproval).map((s) => s.name)).toEqual([
      'Awaiting Approval',
    ]);
    expect(statuses.find((s) => s.name === 'Cancelled')?.category).toBe(
      StatusCategory.CLOSED,
    );
  });

  it('can be run again without adding or changing anything', async () => {
    const snapshot = async () => ({
      organization: await prisma.organization.findUnique({ where: { id: orgId } }),
      taskTypes: await prisma.taskType.findMany({
        where: { orgId },
        orderBy: { id: 'asc' },
      }),
      workflows: await prisma.workflow.findMany({
        where: { orgId },
        orderBy: { id: 'asc' },
      }),
      statuses: await prisma.status.findMany({
        where: { workflow: { orgId } },
        orderBy: { id: 'asc' },
      }),
      transitionRules: await prisma.transitionRule.findMany({
        where: { workflow: { orgId } },
        orderBy: { id: 'asc' },
      }),
    });
    const before = await snapshot();
    expect(before.transitionRules).toHaveLength(DEFAULT_TRANSITIONS.length);

    await seedTasks(prisma);

    expect(await snapshot()).toEqual(before);
  });

  it('adds the transition rules to a default workflow that has none', async () => {
    // A database seeded before the rules existed.
    await prisma.transitionRule.deleteMany({ where: { workflow: { orgId } } });

    await seedTasks(prisma);

    expect(await prisma.transitionRule.count({ where: { workflow: { orgId } } })).toBe(
      DEFAULT_TRANSITIONS.length,
    );
  });

  it('stores every timestamp in the new tables with a time zone', async () => {
    const rows = await prisma.$queryRaw<Array<{ table_name: string; type: string }>>`
      SELECT table_name::text, data_type::text AS type
      FROM information_schema.columns
      WHERE table_schema = current_schema() AND data_type LIKE 'timestamp%'
    `;
    const ours = rows.filter((row) => TABLES.includes(row.table_name));
    expect(ours).toHaveLength(7);
    expect(ours.filter((row) => row.type !== 'timestamp with time zone')).toEqual([]);
  });

  it('has no foreign key from the new tables to users', async () => {
    const rows = await prisma.$queryRaw<Array<{ table_name: string; target: string }>>`
      SELECT c.conrelid::regclass::text AS table_name, c.confrelid::regclass::text AS target
      FROM pg_constraint c
      WHERE c.contype = 'f'
    `;
    const ours = rows.filter((row) => TABLES.includes(row.table_name));
    expect(ours.length).toBeGreaterThan(0);
    expect(ours.filter((row) => row.target === 'users')).toEqual([]);
  });

  it('rejects a duplicate project key and a duplicate member', async () => {
    const project = await createProject();
    try {
      await expect(createProject(project.key)).rejects.toMatchObject({ code: 'P2002' });

      const member = { projectId: project.id, userId: randomUUID() };
      await prisma.projectMember.create({ data: member });
      await expect(prisma.projectMember.create({ data: member })).rejects.toMatchObject({
        code: 'P2002',
      });
    } finally {
      await prisma.project.delete({ where: { id: project.id } });
    }
  });

  it('removes members and lists with their project', async () => {
    const project = await createProject();
    await prisma.projectMember.create({
      data: { projectId: project.id, userId: randomUUID() },
    });
    await prisma.taskList.create({ data: { projectId: project.id, name: 'Backlog' } });

    await prisma.project.delete({ where: { id: project.id } });

    expect(await prisma.projectMember.count({ where: { projectId: project.id } })).toBe(
      0,
    );
    expect(await prisma.taskList.count({ where: { projectId: project.id } })).toBe(0);
  });
});
