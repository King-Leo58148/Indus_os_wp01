import {
  ForbiddenException,
  HttpException,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ApprovalDecisionsService } from './approval-decisions.service';

const now = new Date('2026-12-18T08:00:00Z');
const baseTask = {
  id: 'task-1',
  orgId: 'org-1',
  projectId: 'project-1',
  title: 'The report',
  version: 5,
  status: {
    id: 'status-approval',
    name: 'Awaiting Approval',
    category: 'ACTIVE',
    workflowId: 'wf-1',
    isApproval: true,
    isReview: false,
    isQa: false,
  },
};
const approvalRow = (extra: object = {}, task: object = {}) => ({
  id: 'approval-1',
  taskId: 'task-1',
  requestedBy: 'requester-1',
  approverId: 'approver-1',
  status: 'PENDING',
  dueAt: null,
  createdAt: now,
  updatedAt: now,
  task: { ...baseTask, ...task },
  ...extra,
});
const statuses = [
  { id: 's-ns', name: 'Not Started', category: 'NOT_STARTED', position: 0 },
  { id: 's-ip', name: 'In Progress', category: 'ACTIVE', position: 1 },
  { id: 's-rev', name: 'In Review', category: 'ACTIVE', position: 2, isReview: true },
  {
    id: 's-aa',
    name: 'Awaiting Approval',
    category: 'ACTIVE',
    position: 4,
    isApproval: true,
  },
  { id: 's-done', name: 'Done', category: 'DONE', position: 5 },
  { id: 's-can', name: 'Cancelled', category: 'CLOSED', position: 6 },
];
const asUser = (userId: string) =>
  ({ userId, roles: ['EMPLOYEE'], sessionId: 's' }) as never;
const decideable = {
  isAdmin: false,
  isMember: true,
  permissions: new Set(['approval.decide']),
};
const status = (promise: Promise<unknown>) =>
  promise.then(
    () => 0,
    (err: HttpException) => err.getStatus(),
  );

function setup() {
  const tx = {
    taskApprovalRequest: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn().mockImplementation(async () => ({
        ...approvalRow(),
        status: 'APPROVED',
        decisions: [],
      })),
    },
    taskApprovalDecision: { create: jest.fn().mockResolvedValue({ id: 'decision-1' }) },
    task: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    activityEvent: { create: jest.fn() },
  };
  const prisma = {
    taskApprovalRequest: { findFirst: jest.fn().mockResolvedValue(approvalRow()) },
    status: { findMany: jest.fn().mockResolvedValue(statuses) },
    $transaction: jest.fn((work: (client: typeof tx) => unknown) =>
      work(tx),
    ) as jest.Mock,
  };
  const access = { resolve: jest.fn().mockResolvedValue(decideable) };
  const audit = { write: jest.fn() };
  const notifications = { publish: jest.fn() };
  const service = new ApprovalDecisionsService(
    prisma as never,
    access as never,
    audit,
    notifications,
  );
  return { service, prisma, tx, access, audit, notifications };
}

describe('ApprovalDecisionsService.decide', () => {
  it('T-13: the named approver approves; the decision, activity, audit and a notice follow', async () => {
    const { service, tx, audit, notifications } = setup();

    const result = await service.decide(
      asUser('approver-1'),
      'approval-1',
      { decision: 'APPROVED' } as never,
      { sourceIp: 'ip' },
    );

    expect(tx.taskApprovalRequest.updateMany).toHaveBeenCalledWith({
      where: { id: 'approval-1', status: 'PENDING' },
      data: expect.objectContaining({ status: 'APPROVED' }),
    });
    expect(tx.taskApprovalDecision.create).toHaveBeenCalledWith({
      data: {
        approvalId: 'approval-1',
        decidedBy: 'approver-1',
        decision: 'APPROVED',
        comment: undefined,
      },
    });
    expect(tx.activityEvent.create.mock.calls[0][0].data).toMatchObject({
      eventType: 'task.approval_decided',
      metadata: { approvalId: 'approval-1', decision: 'APPROVED', override: false },
    });
    expect(tx.task.updateMany).not.toHaveBeenCalled(); // an approval does not move the task
    expect(result.status).toBe('APPROVED');
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'APPROVAL_DECIDED', sourceIp: 'ip' }),
    );
    expect(notifications.publish).toHaveBeenCalledWith(
      expect.objectContaining({ recipientUserId: 'requester-1' }),
    );
  });

  it('T-12: refuses someone who is not the named approver', async () => {
    const { service, prisma } = setup();

    await expect(
      service.decide(asUser('peer'), 'approval-1', { decision: 'APPROVED' } as never),
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('T-14: refuses the requester, even an admin who is the named approver', async () => {
    const { service, access, prisma } = setup();
    access.resolve.mockResolvedValue({
      isAdmin: true,
      isMember: true,
      permissions: new Set(),
    });
    prisma.taskApprovalRequest.findFirst.mockResolvedValue(
      approvalRow({ requestedBy: 'admin', approverId: 'admin' }),
    );

    await expect(
      service.decide(asUser('admin'), 'approval-1', { decision: 'APPROVED' } as never),
    ).rejects.toThrow(/requested/);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('T-15: lets an admin decide, audited as an override', async () => {
    const { service, access, audit, tx } = setup();
    access.resolve.mockResolvedValue({
      isAdmin: true,
      isMember: false,
      permissions: new Set(),
    });

    await service.decide(asUser('admin'), 'approval-1', {
      decision: 'APPROVED',
    } as never);

    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'APPROVAL_DECIDED_OVERRIDE' }),
    );
    expect(tx.activityEvent.create.mock.calls[0][0].data.metadata).toMatchObject({
      override: true,
    });
  });

  it('refuses the named approver once they lack approval.decide (a viewer)', async () => {
    const { service, access } = setup();
    access.resolve.mockResolvedValue({
      isAdmin: false,
      isMember: true,
      permissions: new Set(),
    });

    await expect(
      service.decide(asUser('approver-1'), 'approval-1', {
        decision: 'APPROVED',
      } as never),
    ).rejects.toThrow(ForbiddenException);
  });

  it.each(['REJECTED', 'CHANGES_REQUESTED'])(
    'answers 422 for %s without a comment',
    async (decision) => {
      const { service, prisma } = setup();

      for (const comment of [undefined, '', '   ']) {
        await expect(
          service.decide(asUser('approver-1'), 'approval-1', {
            decision,
            comment,
          } as never),
        ).rejects.toThrow(UnprocessableEntityException);
      }
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it('a rejection cancels a task that is waiting for approval', async () => {
    const { service, tx } = setup();

    await service.decide(asUser('approver-1'), 'approval-1', {
      decision: 'REJECTED',
      comment: 'Out of scope',
    } as never);

    expect(tx.task.updateMany).toHaveBeenCalledWith({
      where: { id: 'task-1', version: 5, deletedAt: null },
      data: expect.objectContaining({
        statusId: 's-can',
        version: { increment: 1 },
        cancelReason: 'Approval rejected: Out of scope',
      }),
    });
    const events = tx.activityEvent.create.mock.calls.map((c) => c[0].data);
    expect(events.map((e) => e.eventType)).toEqual([
      'task.approval_decided',
      'task.cancelled',
    ]);
    expect(events[1].metadata).toMatchObject({ via: 'approval_rejected' });
  });

  it('a request for changes sends the task back to In Progress', async () => {
    const { service, tx } = setup();

    await service.decide(asUser('approver-1'), 'approval-1', {
      decision: 'CHANGES_REQUESTED',
      comment: 'Redo section 2',
    } as never);

    expect(tx.task.updateMany).toHaveBeenCalledWith({
      where: { id: 'task-1', version: 5, deletedAt: null },
      data: { statusId: 's-ip', version: { increment: 1 } },
    });
    expect(tx.activityEvent.create.mock.calls[1][0].data).toMatchObject({
      eventType: 'task.status_changed',
      metadata: { via: 'approval_changes_requested' },
    });
  });

  it('falls back to the first plain active status when In Progress was renamed', async () => {
    const { service, prisma, tx } = setup();
    prisma.status.findMany.mockResolvedValue(
      statuses.map((s) => (s.id === 's-ip' ? { ...s, name: 'Doing' } : s)),
    );

    await service.decide(asUser('approver-1'), 'approval-1', {
      decision: 'CHANGES_REQUESTED',
      comment: 'x',
    } as never);

    expect(tx.task.updateMany.mock.calls[0][0].data.statusId).toBe('s-ip');
  });

  it('does not move a task that is not waiting for approval (a request made on demand)', async () => {
    const { service, prisma, tx } = setup();
    prisma.taskApprovalRequest.findFirst.mockResolvedValue(
      approvalRow(
        {},
        { status: { ...baseTask.status, name: 'In Progress', isApproval: false } },
      ),
    );

    await service.decide(asUser('approver-1'), 'approval-1', {
      decision: 'REJECTED',
      comment: 'No',
    } as never);

    expect(tx.task.updateMany).not.toHaveBeenCalled();
    expect(prisma.status.findMany).not.toHaveBeenCalled();
  });

  it('answers 409 and writes nothing when the task changed since it was read', async () => {
    const { service, tx, audit, notifications } = setup();
    tx.task.updateMany.mockResolvedValue({ count: 0 });

    expect(
      await status(
        service.decide(asUser('approver-1'), 'approval-1', {
          decision: 'REJECTED',
          comment: 'No',
        } as never),
      ),
    ).toBe(409);
    expect(audit.write).not.toHaveBeenCalled();
    expect(notifications.publish).not.toHaveBeenCalled();
  });

  it('answers 409 when the workflow has no cancelled or working status to move to', async () => {
    const { service, prisma } = setup();
    prisma.status.findMany.mockResolvedValue(statuses.filter((s) => s.id !== 's-can'));
    expect(
      await status(
        service.decide(asUser('approver-1'), 'approval-1', {
          decision: 'REJECTED',
          comment: 'No',
        } as never),
      ),
    ).toBe(409);

    prisma.status.findMany.mockResolvedValue([statuses[3]]);
    expect(
      await status(
        service.decide(asUser('approver-1'), 'approval-1', {
          decision: 'CHANGES_REQUESTED',
          comment: 'No',
        } as never),
      ),
    ).toBe(409);
  });

  it.each(['APPROVED', 'REJECTED', 'CHANGES_REQUESTED', 'CANCELLED'])(
    'answers 409 for a request that is already %s, and for a lost race',
    async (current) => {
      const { service, prisma, tx } = setup();
      prisma.taskApprovalRequest.findFirst.mockResolvedValue(
        approvalRow({ status: current }),
      );
      expect(
        await status(
          service.decide(asUser('approver-1'), 'approval-1', {
            decision: 'APPROVED',
          } as never),
        ),
      ).toBe(409);

      prisma.taskApprovalRequest.findFirst.mockResolvedValue(approvalRow());
      tx.taskApprovalRequest.updateMany.mockResolvedValue({ count: 0 });
      expect(
        await status(
          service.decide(asUser('approver-1'), 'approval-1', {
            decision: 'APPROVED',
          } as never),
        ),
      ).toBe(409);
      expect(tx.taskApprovalDecision.create).not.toHaveBeenCalled();
    },
  );

  it('answers 404 for a missing approval before any permission check', async () => {
    const { service, prisma, access } = setup();
    prisma.taskApprovalRequest.findFirst.mockResolvedValue(null);

    await expect(
      service.decide(asUser('approver-1'), 'nope', { decision: 'APPROVED' } as never),
    ).rejects.toThrow(NotFoundException);
    expect(access.resolve).not.toHaveBeenCalled();
  });

  it('still succeeds when the audit write and the notice fail', async () => {
    const { service, audit, notifications } = setup();
    audit.write.mockRejectedValue(new Error('down'));
    notifications.publish.mockRejectedValue(new Error('down'));
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation();

    await expect(
      service.decide(asUser('approver-1'), 'approval-1', {
        decision: 'APPROVED',
      } as never),
    ).resolves.toBeDefined();
    expect(logged).toHaveBeenCalledTimes(2);
    logged.mockRestore();
  });
});
