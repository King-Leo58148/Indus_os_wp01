/**
 * Reference data for the tasks module (Developer 2). Safe to run more than once.
 * Run after prisma/seed.ts: npx ts-node prisma/seed-tasks.ts
 *
 * A database that already has the default workflow needs this run again after
 * each migration that adds rules: it adds the missing transition rules and
 * changes nothing else.
 */
import { Prisma, PrismaClient, StatusCategory, TransitionKind } from '@prisma/client';

export const ORGANIZATION = { slug: 'indus-dynamics', name: 'Indus Dynamics' };

// The four types the technical lead confirmed (18 Dec 2026).
export const TASK_TYPES = [
  { code: 'feature', name: 'Feature' },
  { code: 'bug', name: 'Bug' },
  { code: 'task', name: 'Task' },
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

const CHANGE = 'task.status.change';

// The temporary transition table (decisions file, PRs 3.1 and 3.2; question N4). Awaiting
// Approval is not an entry point here: a task reaches it only when a review
// passes. Entering a done status is also gated, and is refused for now.
const rule = (
  kind: TransitionKind,
  from: string,
  to: string,
  requiresReason: boolean,
  requiredPermission: string,
) => ({ kind, from, to, requiresReason, requiredPermission });
const move = (from: string, to: string, requiresReason = false) =>
  rule(TransitionKind.TRANSITION, from, to, requiresReason, CHANGE);
const cancel = (from: string) =>
  rule(TransitionKind.CANCEL, from, 'Cancelled', true, 'task.cancel');
const reopen = (from: string, to: string) =>
  rule(TransitionKind.REOPEN, from, to, true, 'task.reopen');

export const DEFAULT_TRANSITIONS: ReadonlyArray<{
  from: string;
  to: string;
  kind: TransitionKind;
  requiredPermission: string;
  requiresReason: boolean;
}> = [
  move('Not Started', 'In Progress'),
  move('In Progress', 'Not Started', true),
  move('In Progress', 'In Review'),
  move('In Review', 'In Progress', true),
  move('In Review', 'QA'),
  move('QA', 'In Progress', true),
  move('In Review', 'Done'),
  move('QA', 'Done'),
  move('Awaiting Approval', 'Done'),
  // Cancel and reopen have their own routes (PR 3.2), and always need a reason.
  cancel('Not Started'),
  cancel('In Progress'),
  cancel('In Review'),
  cancel('QA'),
  cancel('Awaiting Approval'),
  reopen('Done', 'In Progress'),
  reopen('Cancelled', 'Not Started'),
];

/**
 * Adds the rules a workflow lacks. A rule that exists is left as it is, so a
 * rule someone has edited is not put back. Rules whose statuses were renamed
 * or removed are skipped.
 */
export async function seedTransitionRules(
  tx: Prisma.TransactionClient,
  workflowId: string,
): Promise<void> {
  const statuses = await tx.status.findMany({ where: { workflowId } });
  const byName = new Map(statuses.map((status) => [status.name, status.id]));
  for (const rule of DEFAULT_TRANSITIONS) {
    const fromStatusId = byName.get(rule.from);
    const toStatusId = byName.get(rule.to);
    if (!fromStatusId || !toStatusId) continue;
    await tx.transitionRule.upsert({
      where: {
        workflowId_fromStatusId_toStatusId: { workflowId, fromStatusId, toStatusId },
      },
      update: {},
      create: {
        workflowId,
        fromStatusId,
        toStatusId,
        kind: rule.kind,
        requiredPermission: rule.requiredPermission,
        requiresReason: rule.requiresReason,
      },
    });
  }
}

export async function seedTasks(prisma: PrismaClient): Promise<void> {
  // The default 5s interactive-transaction timeout isn't enough over a
  // Neon pooled connection for this nested workflow+statuses create —
  // reproduced consistently (P2028) while testing unrelated work; bumped,
  // not otherwise touched. Bumped again after adding transition-rule
  // seeding to the same transaction: 16 sequential upserts pushed it past
  // 15s too, reproduced consistently (P2028), not a one-off network blip.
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
      let workflowId = existing?.id;
      if (!existing) {
        const created = await tx.workflow.create({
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
        workflowId = created.id;
      }
      await seedTransitionRules(tx, workflowId!);
    },
    { timeout: 30_000 },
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
