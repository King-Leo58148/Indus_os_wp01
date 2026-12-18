import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { ApprovalsService } from './approvals.service';
import { encodeCursor } from './cursor';
import { defaultGate } from './gates.service';

const now = new Date('2026-12-18T08:00:00Z');
const DUE = '2027-12-01T10:00:00.000Z';
const task = {
  id: 'task-1',
  orgId: 'org-1',
  projectId: 'project-1',
  title: 'The report',
  assigneeId: 'assignee-1',
  reviewerId: 'reviewer-1',
  statusId: 'status-progress',
  version: 3,
  deletedAt: null,
  status: {
    id: 'status-progress',
    name: 'In Progress',
    category: 'ACTIVE',
    workflowId: 'wf-1',
    isApproval: false,
    isReview: false,
  },
};
const approvalRow = {
  id: '33333333-3333-4333-8333-333333333333',
  taskId: 'task-1',
  requestedBy: 'requester-1',
  approverId: 'manager-1',
  status: 'PENDING',
  dueAt: new Date(DUE),
  createdAt: now,
  updatedAt: now,
};
const asUser = (userId: string) =>
  ({ userId, roles: ['EMPLOYEE'], sessionId: 's' }) as never;
const dto = { approverId: 'manager-1', dueAt: DUE };
const hash = createHash('sha256')
  .update(JSON.stringify(['task-1', 'manager-1', DUE]))
  .digest('hex');
const status = (promise: Promise<unknown>) =>
  promise.then(
    () => 0,
    (err: HttpException) => err.getStatus(),
  );

function setup() {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    taskApprovalRequest: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue(approvalRow),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn(),
    },
    task: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    activityEvent: { create: jest.fn() },
    idempotencyKey: { create: jest.fn() },
  };
  const prisma = {
    task: { findFirst: jest.fn().mockResolvedValue(task) },
    taskApprovalRequest: {
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
    },
    status: {
      findFirst: jest.fn().mockResolvedValue({ id: 'status-review', name: 'In Review' }),
    },
    userRole: { findFirst: jest.fn().mockResolvedValue({ userId: 'manager-1' }) },
    idempotencyKey: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn((work: (client: typeof tx) => unknown) =>
      work(tx),
    ) as jest.Mock,
  };
  const access = {
    assertCan: jest.fn().mockResolvedValue(undefined),
    assignmentBlock: jest.fn().mockResolvedValue(null),
    isLead: jest.fn().mockResolvedValue(false),
    readableProjectIds: jest.fn().mockResolvedValue(['project-1']),
  };
  const audit = { write: jest.fn() };
  const notifications = { publish: jest.fn() };
  const gates = { gateFor: jest.fn().mockResolvedValue(defaultGate('feature')) };
  const eventBus = { emit: jest.fn() };
  const service = new ApprovalsService(
    prisma as never,
    access as never,
    audit,
    notifications,
    gates as never,
    eventBus,
  );
  return { service, prisma, tx, access, audit, notifications, gates, eventBus };
}

describe('ApprovalsService.create', () => {
  it('saves the request and its activity, then audits and emits approval.requested', async () => {
    const { service, tx, access, audit, notifications, eventBus } = setup();

    const result = await service.create(asUser('requester-1'), 'task-1', dto, {
      sourceIp: 'ip',
    });

    expect(access.assertCan).toHaveBeenCalledWith(
      expect.anything(),
      'project-1',
      'approval.request.create',
    );
    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.taskApprovalRequest.create).toHaveBeenCalledWith({
      data: {
        taskId: 'task-1',
        requestedBy: 'requester-1',
        approverId: 'manager-1',
        dueAt: new Date(DUE),
      },
    });
    expect(tx.activityEvent.create.mock.calls[0][0].data).toMatchObject({
      eventType: 'task.approval_requested',
      actorId: 'requester-1',
    });
    expect(tx.task.updateMany).not.toHaveBeenCalled(); // the task does not move
    expect(result).toMatchObject({
      id: approvalRow.id,
      status: 'PENDING',
      overdue: false,
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'APPROVAL_REQUESTED', sourceIp: 'ip' }),
    );
    // The approver's notice now comes from the event, not a direct call.
    expect(notifications.publish).not.toHaveBeenCalled();
    expect(eventBus.emit).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventName: 'approval.requested',
        recordId: 'task-1',
        actorId: 'requester-1',
        idempotencyKey: `approval.requested:${approvalRow.id}`,
        orgId: 'org-1',
        schemaVersion: '1.0',
        payload: {
          taskId: 'task-1',
          taskTitle: 'The report',
          approvalId: approvalRow.id,
          approverId: 'manager-1',
          requestedBy: 'requester-1',
          dueAt: DUE,
        },
      }),
    );
    expect(audit.write.mock.invocationCallOrder[0]).toBeLessThan(
      eventBus.emit.mock.invocationCallOrder[0],
    );
  });

  it('answers 404 before any permission check, and 403 without the permission', async () => {
    const { service, prisma, access } = setup();
    prisma.task.findFirst.mockResolvedValue(null);
    await expect(service.create(asUser('r'), 'task-1', dto)).rejects.toThrow(
      NotFoundException,
    );
    expect(access.assertCan).not.toHaveBeenCalled();

    prisma.task.findFirst.mockResolvedValue(task);
    access.assertCan.mockRejectedValue(new ForbiddenException());
    await expect(service.create(asUser('r'), 'task-1', dto)).rejects.toThrow(
      ForbiddenException,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(['DONE', 'CLOSED'])(
    'answers 409 task_closed for a %s task',
    async (category) => {
      const { service, prisma } = setup();
      prisma.task.findFirst.mockResolvedValue({
        ...task,
        status: { ...task.status, category },
      });

      expect(await status(service.create(asUser('requester-1'), 'task-1', dto))).toBe(
        409,
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it('answers 409 approval_pending when a request is already waiting', async () => {
    const { service, tx } = setup();
    tx.taskApprovalRequest.findFirst.mockResolvedValue({ id: 'other' });

    let error: HttpException | undefined;
    await service.create(asUser('requester-1'), 'task-1', dto).catch((e) => (error = e));

    expect(JSON.stringify(error?.getResponse())).toContain('approval_pending');
    expect(tx.taskApprovalRequest.create).not.toHaveBeenCalled();
  });

  it('emits nothing when the request is refused or already pending', async () => {
    const refused = setup();
    refused.access.assertCan.mockRejectedValue(new ForbiddenException());
    await refused.service.create(asUser('requester-1'), 'task-1', dto).catch(() => null);
    expect(refused.eventBus.emit).not.toHaveBeenCalled();

    const pending = setup();
    pending.tx.taskApprovalRequest.findFirst.mockResolvedValue({ id: 'other' });
    await pending.service.create(asUser('requester-1'), 'task-1', dto).catch(() => null);
    expect(pending.eventBus.emit).not.toHaveBeenCalled();
  });

  describe('the approver', () => {
    it.each([
      ['the requester', 'requester-1'],
      ['the assignee', 'assignee-1'],
      ['the task’s reviewer', 'reviewer-1'],
    ])('answers 422 when the approver is %s', async (_n, approverId) => {
      const { service, prisma } = setup();

      await expect(
        service.create(asUser('requester-1'), 'task-1', { ...dto, approverId }),
      ).rejects.toThrow(UnprocessableEntityException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it.each([
      ['NOT_MEMBER', /member/],
      ['VIEWER', /viewer/],
    ])('answers 400 for an approver who is %s', async (block, message) => {
      const { service, access } = setup();
      access.assignmentBlock.mockResolvedValue(block);

      await expect(service.create(asUser('requester-1'), 'task-1', dto)).rejects.toThrow(
        message,
      );
    });

    it('answers 400 for an approver without the manager role', async () => {
      const { service, prisma } = setup();
      prisma.userRole.findFirst.mockResolvedValue(null);

      await expect(service.create(asUser('requester-1'), 'task-1', dto)).rejects.toThrow(
        /MANAGER role/,
      );
    });

    it("accepts only the approver named in the project's gate rule (422 for another)", async () => {
      const { service, gates, prisma } = setup();
      gates.gateFor.mockResolvedValue({
        ...defaultGate('feature'),
        approverUserId: 'named-1',
      });

      await expect(service.create(asUser('requester-1'), 'task-1', dto)).rejects.toThrow(
        UnprocessableEntityException,
      );
      await expect(
        service.create(asUser('requester-1'), 'task-1', {
          ...dto,
          approverId: 'named-1',
        }),
      ).resolves.toBeDefined();
      // The named approver needs no particular role.
      expect(prisma.userRole.findFirst).not.toHaveBeenCalled();
    });

    it("asks for the gate rule's approver role instead of MANAGER", async () => {
      const { service, gates, prisma } = setup();
      gates.gateFor.mockResolvedValue({
        ...defaultGate('feature'),
        approverRole: 'DIRECTOR',
      });

      await service.create(asUser('requester-1'), 'task-1', dto);
      expect(prisma.userRole.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: 'manager-1', role: { name: 'DIRECTOR', deletedAt: null } },
        }),
      );

      prisma.userRole.findFirst.mockResolvedValue(null);
      await expect(service.create(asUser('requester-1'), 'task-1', dto)).rejects.toThrow(
        /DIRECTOR role/,
      );
    });

    it('still refuses the requester, assignee and reviewer even when the rule names them', async () => {
      const { service, gates } = setup();
      gates.gateFor.mockResolvedValue({
        ...defaultGate('feature'),
        approverUserId: 'requester-1',
      });

      await expect(
        service.create(asUser('requester-1'), 'task-1', {
          ...dto,
          approverId: 'requester-1',
        }),
      ).rejects.toThrow(UnprocessableEntityException);
      expect(gates.gateFor).not.toHaveBeenCalled();
    });

    it.each([DUE.replace('2027', '2020'), 'garbage'])(
      'answers 400 for a deadline that is not in the future (%s)',
      async (dueAt) => {
        const { service } = setup();

        await expect(
          service.create(asUser('requester-1'), 'task-1', { ...dto, dueAt }),
        ).rejects.toThrow(BadRequestException);
      },
    );
  });

  describe('Idempotency-Key', () => {
    it('answers 400 for a bad key', async () => {
      const { service } = setup();

      await expect(
        service.create(asUser('r'), 'task-1', dto, { idempotencyKey: '' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('stores the key in the same transaction', async () => {
      const { service, tx } = setup();

      await service.create(asUser('requester-1'), 'task-1', dto, {
        idempotencyKey: 'k1',
      });

      expect(tx.idempotencyKey.create.mock.calls[0][0].data).toMatchObject({
        endpoint: 'POST /tasks/{id}/approvals',
        key: 'k1',
        requestHash: hash,
      });
    });

    it('replays the stored response, and answers 409 for other details', async () => {
      const { service, prisma, eventBus } = setup();
      prisma.idempotencyKey.findUnique.mockResolvedValue({
        requestHash: hash,
        responseBody: { id: 'stored' },
      });
      await expect(
        service.create(asUser('requester-1'), 'task-1', dto, { idempotencyKey: 'k1' }),
      ).resolves.toEqual({ id: 'stored' });
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(eventBus.emit).not.toHaveBeenCalled();

      prisma.idempotencyKey.findUnique.mockResolvedValue({
        requestHash: 'x',
        responseBody: {},
      });
      await expect(
        service.create(asUser('requester-1'), 'task-1', dto, { idempotencyKey: 'k1' }),
      ).rejects.toThrow(ConflictException);
    });

    it('returns the winner’s response when two copies race', async () => {
      const { service, prisma } = setup();
      prisma.$transaction.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('dup', {
          code: 'P2002',
          clientVersion: 't',
        }),
      );
      prisma.idempotencyKey.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ requestHash: hash, responseBody: { id: 'winner' } });

      await expect(
        service.create(asUser('requester-1'), 'task-1', dto, { idempotencyKey: 'k1' }),
      ).resolves.toEqual({ id: 'winner' });
    });
  });

  it('still succeeds when the audit write and the event fail', async () => {
    const { service, audit, eventBus } = setup();
    audit.write.mockRejectedValue(new Error('down'));
    eventBus.emit.mockRejectedValue(new Error('down'));
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation();

    await expect(
      service.create(asUser('requester-1'), 'task-1', dto),
    ).resolves.toBeDefined();
    expect(logged).toHaveBeenCalledTimes(2);
    logged.mockRestore();
  });
});

describe('ApprovalsService.handOff', () => {
  const input = {
    task: { ...task, status: task.status } as never,
    requestedBy: 'reviewer-1',
    approverId: 'manager-1',
    dueAt: new Date(DUE),
    reviewId: 'review-1',
    approvalStatusId: 'status-approval',
    approvalStatusName: 'Awaiting Approval',
  };

  it('creates the request, moves the task with a version check, and records both', async () => {
    const { service, tx } = setup();

    const result = await service.handOff(tx as never, input);

    expect(result.id).toBe(approvalRow.id);
    expect(tx.task.updateMany).toHaveBeenCalledWith({
      where: { id: 'task-1', version: 3, deletedAt: null },
      data: { statusId: 'status-approval', version: { increment: 1 } },
    });
    const types = tx.activityEvent.create.mock.calls.map((c) => c[0].data.eventType);
    expect(types).toEqual(['task.approval_requested', 'task.status_changed']);
    expect(tx.activityEvent.create.mock.calls[1][0].data).toMatchObject({
      afterJson: { status: 'Awaiting Approval', version: 4 },
      metadata: { via: 'review_completed', reviewId: 'review-1' },
    });
  });

  it('answers 409 version_conflict when the task changed meanwhile', async () => {
    const { service, tx } = setup();
    tx.task.updateMany.mockResolvedValue({ count: 0 });

    expect(await status(service.handOff(tx as never, input))).toBe(409);
  });

  it('answers 409 approval_pending when one is already waiting', async () => {
    const { service, tx } = setup();
    tx.taskApprovalRequest.findFirst.mockResolvedValue({ id: 'other' });

    expect(await status(service.handOff(tx as never, input))).toBe(409);
    expect(tx.task.updateMany).not.toHaveBeenCalled();
  });
});

describe('ApprovalsService.cancel', () => {
  const stored = (extra: object = {}, taskExtra: object = {}) => ({
    ...approvalRow,
    task: { ...task, ...taskExtra },
    ...extra,
  });

  it('lets the requester cancel, keeps a task that is not waiting where it is', async () => {
    const { service, prisma, tx, audit, notifications, eventBus } = setup();
    prisma.taskApprovalRequest.findFirst.mockResolvedValue(stored());
    tx.taskApprovalRequest.findUniqueOrThrow.mockResolvedValue({
      ...approvalRow,
      status: 'CANCELLED',
    });

    const result = await service.cancel(asUser('requester-1'), approvalRow.id);

    expect(result.status).toBe('CANCELLED');
    expect(tx.task.updateMany).not.toHaveBeenCalled();
    expect(tx.activityEvent.create.mock.calls[0][0].data.eventType).toBe(
      'task.approval_cancelled',
    );
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'APPROVAL_CANCELLED' }),
    );
    // The approver is told; the requester made the change.
    expect(notifications.publish).toHaveBeenCalledTimes(1);
    expect(notifications.publish).toHaveBeenCalledWith(
      expect.objectContaining({ recipientUserId: 'manager-1' }),
    );
    // Cancel keeps its direct notice and has no domain event.
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('sends a task waiting in Awaiting Approval back to In Review', async () => {
    const { service, prisma, tx } = setup();
    prisma.taskApprovalRequest.findFirst.mockResolvedValue(
      stored(
        {},
        { status: { ...task.status, name: 'Awaiting Approval', isApproval: true } },
      ),
    );
    tx.taskApprovalRequest.findUniqueOrThrow.mockResolvedValue({
      ...approvalRow,
      status: 'CANCELLED',
    });

    await service.cancel(asUser('requester-1'), approvalRow.id);

    expect(prisma.status.findFirst).toHaveBeenCalledWith({
      where: { workflowId: 'wf-1', isReview: true },
    });
    expect(tx.task.updateMany).toHaveBeenCalledWith({
      where: { id: 'task-1', version: 3, deletedAt: null },
      data: { statusId: 'status-review', version: { increment: 1 } },
    });
  });

  it('C3: refuses a member who did not request it, lets a lead cancel any', async () => {
    const { service, prisma, access, tx } = setup();
    prisma.taskApprovalRequest.findFirst.mockResolvedValue(stored());
    await expect(service.cancel(asUser('peer'), approvalRow.id)).rejects.toThrow(
      ForbiddenException,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();

    access.isLead.mockResolvedValue(true);
    tx.taskApprovalRequest.findUniqueOrThrow.mockResolvedValue({
      ...approvalRow,
      status: 'CANCELLED',
    });
    await expect(service.cancel(asUser('lead'), approvalRow.id)).resolves.toBeDefined();
  });

  it('refuses without approval.cancel, and answers 404 for a missing approval', async () => {
    const { service, prisma, access } = setup();
    prisma.taskApprovalRequest.findFirst.mockResolvedValue(null);
    await expect(service.cancel(asUser('x'), 'nope')).rejects.toThrow(NotFoundException);

    prisma.taskApprovalRequest.findFirst.mockResolvedValue(stored());
    access.assertCan.mockRejectedValue(new ForbiddenException());
    await expect(service.cancel(asUser('requester-1'), approvalRow.id)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it.each(['APPROVED', 'REJECTED', 'CHANGES_REQUESTED', 'CANCELLED'])(
    'answers 409 for a request that is %s, and for a lost race',
    async (current) => {
      const { service, prisma, tx } = setup();
      prisma.taskApprovalRequest.findFirst.mockResolvedValue(stored({ status: current }));
      expect(await status(service.cancel(asUser('requester-1'), approvalRow.id))).toBe(
        409,
      );

      prisma.taskApprovalRequest.findFirst.mockResolvedValue(stored());
      tx.taskApprovalRequest.updateMany.mockResolvedValue({ count: 0 });
      expect(await status(service.cancel(asUser('requester-1'), approvalRow.id))).toBe(
        409,
      );
      expect(tx.activityEvent.create).not.toHaveBeenCalled();
    },
  );
});

describe('ApprovalsService reads', () => {
  const stored = { ...approvalRow, task: { projectId: 'project-1' } };

  it('findOne checks approval.read; 404 when missing', async () => {
    const { service, prisma, access } = setup();
    prisma.taskApprovalRequest.findFirst.mockResolvedValue(stored);
    await expect(service.findOne(asUser('x'), approvalRow.id)).resolves.toMatchObject({
      id: approvalRow.id,
    });
    expect(access.assertCan).toHaveBeenCalledWith(
      expect.anything(),
      'project-1',
      'approval.read',
    );

    prisma.taskApprovalRequest.findFirst.mockResolvedValue(null);
    await expect(service.findOne(asUser('x'), 'nope')).rejects.toThrow(NotFoundException);
  });

  it('marks a pending request overdue only after its deadline', async () => {
    const { service, prisma } = setup();
    prisma.taskApprovalRequest.findFirst.mockResolvedValue({
      ...stored,
      dueAt: new Date('2020-01-01T00:00:00Z'),
    });
    expect((await service.findOne(asUser('x'), approvalRow.id)).overdue).toBe(true);

    prisma.taskApprovalRequest.findFirst.mockResolvedValue({
      ...stored,
      status: 'CANCELLED',
      dueAt: new Date('2020-01-01T00:00:00Z'),
    });
    expect((await service.findOne(asUser('x'), approvalRow.id)).overdue).toBe(false);
  });

  it('listForTask: 404, 403 and pagination', async () => {
    const { service, prisma, access } = setup();
    const rows = [1, 2, 3].map((n) => ({
      ...approvalRow,
      id: `00000000-0000-4000-8000-00000000000${n}`,
    }));
    prisma.taskApprovalRequest.findMany.mockResolvedValue(rows);

    const page = await service.listForTask(asUser('x'), 'task-1', { limit: 2 });
    expect(page.next_cursor).toBe(encodeCursor(rows[1].id));
    expect(page.data).toHaveLength(2);

    access.assertCan.mockRejectedValue(new ForbiddenException());
    await expect(service.listForTask(asUser('x'), 'task-1', {})).rejects.toThrow(
      ForbiddenException,
    );
    prisma.task.findFirst.mockResolvedValue(null);
    await expect(service.listForTask(asUser('x'), 'task-1', {})).rejects.toThrow(
      NotFoundException,
    );
  });

  it('list keeps the readable-projects limit in an AND and filters by approver and status', async () => {
    const { service, prisma } = setup();

    await service.list(asUser('x'), {
      approverId: 'manager-1',
      status: 'PENDING',
    } as never);

    const where = prisma.taskApprovalRequest.findMany.mock.calls[0][0].where;
    expect(where.AND).toEqual([{ task: { projectId: { in: ['project-1'] } } }]);
    expect(where).toMatchObject({ approverId: 'manager-1', status: 'PENDING' });
  });

  it('list returns nothing, without a query, when no project is readable', async () => {
    const { service, prisma, access } = setup();
    access.readableProjectIds.mockResolvedValue([]);

    await expect(service.list(asUser('x'), {})).resolves.toEqual({
      data: [],
      next_cursor: null,
    });
    expect(prisma.taskApprovalRequest.findMany).not.toHaveBeenCalled();
  });

  it('rejects a cursor that is not a readable approval', async () => {
    const { service, prisma } = setup();
    prisma.taskApprovalRequest.findFirst.mockResolvedValue(null);

    await expect(
      service.list(asUser('x'), { cursor: encodeCursor(approvalRow.id) }),
    ).rejects.toThrow(BadRequestException);
  });
});
