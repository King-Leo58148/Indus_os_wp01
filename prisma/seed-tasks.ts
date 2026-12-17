/**
 * Reference data for the tasks module (Developer 2). Safe to run more than once.
 * Run after prisma/seed.ts: npx ts-node prisma/seed-tasks.ts
 */
import { PrismaClient, StatusCategory } from '@prisma/client';

export const ORGANIZATION = { slug: 'indus-dynamics', name: 'Indus Dynamics' };

export const TASK_TYPES = [
  { code: 'feature', name: 'Feature' },
  { code: 'release', name: 'Release' },
];

export const DEFAULT_WORKFLOW_NAME = 'Default';

// Names follow PRD section 5 (W1 and W5). "Awaiting Approval" is a temporary
// name that the technical lead has not confirmed (question 17).
export const DEFAULT_STATUSES = [
  { name: 'Not Started', category: StatusCategory.NOT_STARTED, isInitial: true },
  { name: 'In Progress', category: StatusCategory.ACTIVE },
  { name: 'In Review', category: StatusCategory.ACTIVE, isReview: true },
  { name: 'QA', category: StatusCategory.ACTIVE, isQa: true },
  { name: 'Awaiting Approval', category: StatusCategory.ACTIVE, isApproval: true },
  { name: 'Done', category: StatusCategory.DONE },
  { name: 'Cancelled', category: StatusCategory.CLOSED },
];

export async function seedTasks(prisma: PrismaClient): Promise<void> {
  // The default 5s interactive-transaction timeout isn't enough over a
  // Neon pooled connection for this nested workflow+statuses create —
  // reproduced consistently (P2028) while testing unrelated work; bumped,
  // not otherwise touched.
  await prisma.$transaction(
    async (tx) => {
      const organization = await tx.organization.upsert({
        where: { slug: ORGANIZATION.slug },
        update: {},
        create: ORGANIZATION,
      });
      const orgId = organization.id;

      for (const type of TASK_TYPES) {
        await tx.taskType.upsert({
          where: { orgId_code: { orgId, code: type.code } },
          update: {},
          create: { orgId, ...type },
        });
      }

      // An existing default workflow is left alone, so a rerun cannot add a
      // second initial status next to one that was renamed or edited.
      const existing = await tx.workflow.findFirst({
        where: { orgId, isDefault: true, taskTypeId: null },
      });
      if (!existing) {
        await tx.workflow.create({
          data: {
            orgId,
            name: DEFAULT_WORKFLOW_NAME,
            isDefault: true,
            statuses: {
              create: DEFAULT_STATUSES.map((status, position) => ({
                ...status,
                position,
              })),
            },
          },
        });
      }
    },
    { timeout: 15_000 },
  );
}

if (require.main === module) {
  const prisma = new PrismaClient();
  seedTasks(prisma)
    .then(() => console.log('Seeded tasks reference data.'))
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
