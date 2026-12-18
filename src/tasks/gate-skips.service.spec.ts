import {
  ForbiddenException,
  HttpException,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { defaultGate } from './gates.service';
import { GateSkipsService } from './gate-skips.service';

const now = new Date('2026-12-18T09:00:00Z');
const task = {
  id: 'task-1',
  orgId: 'org-1',
  projectId: 'project-1',
  title: 'The report',
  statusId: 's-review',
  taskTypeId: 'type-feature',
  assigneeId: 'assignee-1',
  reviewerId: 'reviewer-1',
  createdBy: 'creator-1',
  status: { id: 's-review', name: 'In Review', category: 'ACTIVE' },
};
const user = { userId: 'lead-1', roles: ['EMPLOYEE'], sessionId: 's' } as never;
const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => '',
    (err: HttpException) => (err.getResponse() as { error?: string }).error,
  );

function setup() {
  const tx = {
    $queryRaw: jest.fn(),
    task: { findUniqueOrThrow: jest.fn().mockResolvedValue(task) },
    taskApprovalRequest: { count: jest.fn().mockResolvedValue(0) },
    activityEvent: {
      create: jest.fn().mockResolvedValue({ id: BigInt(42), createdAt: now }),
    },
  };
  const prisma = {
    task: { findFirst: jest.fn().mockResolvedValue(task) },
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
  };
  const access = { assertCan: jest.fn().mockResolvedValue(undefined) };
  const gates = { gateFor: jest.fn().mockResolvedValue(defaultGate('feature')) };
  const audit = { write: jest.fn() };
  const notifications = { publish: jest.fn() };
  const service = new GateSkipsService(
    prisma as never,
    access as never,
    gates as never,
    audit,
    notifications,
  );
  return { service, prisma, tx, access, gates, audit, notifications };
}

describe('GateSkipsService.skip', () => {
  it('T-18: records the skip as an activity event, audits it and tells the team', async () => {
    const { service, tx, access, audit, notifications } = setup();

    const result = await service.skip(
      user,
      'task-1',
      { gate: 'QA', reason: ' Hotfix, QA after release ' },
      { sourceIp: 'ip' },
    );

    expect(access.assertCan).toHaveBeenCalledWith(
      user,
      'project-1',
      'workflow.gate.skip',
    );
    expect(tx.$queryRaw).toHaveBeenCalled(); // the task row is locked
    expect(tx.activityEvent.create).toHaveBeenCalledWith({
      data: {
        orgId: 'org-1',
        entityType: 'task',
        entityId: 'task-1',
        actorId: 'lead-1',
        eventType: 'task.gate_skipped',
        metadata: {
          gate: 'QA',
          reason: 'Hotfix, QA after release',
          statusId: 's-review',
        },
      },
    });
    expect(result).toEqual({
      id: '42',
      taskId: 'task-1',
      gate: 'QA',
      reason: 'Hotfix, QA after release',
      skippedBy: 'lead-1',
      skippedAt: now.toISOString(),
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'GATE_SKIPPED', sourceIp: 'ip' }),
    );
    expect(
      notifications.publish.mock.calls.map((c) => c[0].recipientUserId).sort(),
    ).toEqual(['assignee-1', 'creator-1', 'reviewer-1']);
  });

  it('never notifies the actor', async () => {
    const { service, notifications } = setup();

    await service.skip({ ...(user as object), userId: 'assignee-1' } as never, 'task-1', {
      gate: 'QA',
      reason: 'x',
    });

    expect(
      notifications.publish.mock.calls.map((c) => c[0].recipientUserId),
    ).not.toContain('assignee-1');
  });

  it('T-17: refuses without workflow.gate.skip and writes nothing', async () => {
    const { service, access, prisma } = setup();
    access.assertCan.mockRejectedValue(new ForbiddenException());

    await expect(
      service.skip(user, 'task-1', { gate: 'QA', reason: 'x' }),
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([undefined, '', '   '])('answers 422 without a reason (%p)', async (reason) => {
    const { service, prisma } = setup();

    await expect(service.skip(user, 'task-1', { gate: 'QA', reason })).rejects.toThrow(
      UnprocessableEntityException,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers 404 for a missing task before checking access', async () => {
    const { service, prisma, access } = setup();
    prisma.task.findFirst.mockResolvedValue(null);

    await expect(service.skip(user, 'nope', { gate: 'QA', reason: 'x' })).rejects.toThrow(
      NotFoundException,
    );
    expect(access.assertCan).not.toHaveBeenCalled();
  });

  it.each(['DONE', 'CLOSED'])(
    'answers 409 task_closed for a task in a %s status',
    async (category) => {
      const { service, tx } = setup();
      tx.task.findUniqueOrThrow.mockResolvedValue({
        ...task,
        status: { ...task.status, category },
      });

      expect(
        await codeOf(service.skip(user, 'task-1', { gate: 'QA', reason: 'x' })),
      ).toBe('task_closed');
      expect(tx.activityEvent.create).not.toHaveBeenCalled();
    },
  );

  it('answers 409 gate_not_required for a gate the task does not need', async () => {
    const { service, gates, tx } = setup();
    gates.gateFor.mockResolvedValue(defaultGate('task')); // no QA for a plain task

    expect(await codeOf(service.skip(user, 'task-1', { gate: 'QA', reason: 'x' }))).toBe(
      'gate_not_required',
    );
    expect(tx.activityEvent.create).not.toHaveBeenCalled();
  });

  it('answers 409 approval_pending when skipping approval with a request still pending', async () => {
    const { service, tx } = setup();
    tx.taskApprovalRequest.count.mockResolvedValue(1);

    expect(
      await codeOf(service.skip(user, 'task-1', { gate: 'APPROVAL', reason: 'x' })),
    ).toBe('approval_pending');
    expect(tx.activityEvent.create).not.toHaveBeenCalled();
  });

  it('still succeeds when the audit write and the notices fail', async () => {
    const { service, audit, notifications } = setup();
    audit.write.mockRejectedValue(new Error('down'));
    notifications.publish.mockRejectedValue(new Error('down'));
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation();

    await expect(
      service.skip(user, 'task-1', { gate: 'REVIEW', reason: 'x' }),
    ).resolves.toBeDefined();
    expect(logged).toHaveBeenCalledTimes(4);
    logged.mockRestore();
  });
});
