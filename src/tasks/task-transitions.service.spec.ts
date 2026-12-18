import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { parseIfMatch } from './task-concurrency';
import { GatesService } from './gates.service';
import { TaskTransitionsService } from './task-transitions.service';

const now = new Date('2026-12-17T08:00:00Z');
const inProgress = { id: 's-progress', name: 'In Progress', workflowId: 'w1' };
const inReview = {
  id: 's-review',
  name: 'In Review',
  category: 'ACTIVE',
  workflowId: 'w1',
};
const done = { id: 's-done', name: 'Done', category: 'DONE', workflowId: 'w1' };
const task = {
  id: 'task-1',
  orgId: 'org-1',
  projectId: 'project-1',
  statusId: inProgress.id,
  version: 3,
  createdBy: 'creator-1',
  assigneeId: 'assignee-1',
  deletedAt: null,
  status: { ...inProgress, category: 'ACTIVE' },
};
const moved = {
  ...task,
  statusId: inReview.id,
  version: 4,
  status: inReview,
  priority: 'NONE',
  startDate: null,
  dueDate: null,
  createdAt: now,
  updatedAt: now,
};
const rule = {
  id: 'rule-1',
  requiresReason: false,
  requiredPermission: 'task.status.change',
};

function setup() {
  // The real gates, reading from the same fakes inside and outside the
  // transaction. Defaults: no gate rule, passed reviews, no approval.
  const gateReads = {
    gateRule: { findUnique: jest.fn().mockResolvedValue(null) },
    taskType: { findUnique: jest.fn().mockResolvedValue({ code: 'feature' }) },
    review: { findFirst: jest.fn().mockResolvedValue({ status: 'PASSED' }) },
    taskApprovalRequest: { findFirst: jest.fn().mockResolvedValue(null) },
  };
  const skips = jest.fn().mockResolvedValue(null);
  const tx = {
    ...gateReads,
    task: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn().mockResolvedValue(moved),
    },
    activityEvent: { create: jest.fn(), findFirst: skips },
    idempotencyKey: { create: jest.fn() },
  };
  const prisma = {
    ...gateReads,
    activityEvent: { findFirst: skips },
    task: { findFirst: jest.fn().mockResolvedValue(task) },
    status: { findUnique: jest.fn().mockResolvedValue(inReview) },
    transitionRule: { findFirst: jest.fn().mockResolvedValue(rule) },
    idempotencyKey: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
  };
  const access = { assertCan: jest.fn(), isLead: jest.fn().mockResolvedValue(false) };
  const audit = { write: jest.fn() };
  const eventBus = { emit: jest.fn() };
  const service = new TaskTransitionsService(
    prisma as never,
    access as never,
    audit,
    eventBus as never,
    new GatesService(prisma as never),
  );
  return { service, prisma, tx, access, audit, eventBus };
}

const user = { userId: 'user-1', roles: ['EMPLOYEE'], sessionId: 's-1' } as never;
const dto = { statusId: inReview.id };
const opts = { ifMatch: '3' };

const statusOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 0,
    (err: HttpException) => err.getStatus(),
  );
const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => '',
    (err: HttpException) => (err.getResponse() as { error?: string }).error,
  );

describe('parseIfMatch', () => {
  it.each([
    ['3', 3],
    ['"3"', 3],
    ['W/"3"', 3],
    [' 12 ', 12],
  ])('reads %s as version %i', (header, version) => {
    expect(parseIfMatch(header)).toBe(version);
  });

  it.each([undefined, '', '  '])('answers 428 for a missing header (%p)', (header) => {
    try {
      parseIfMatch(header);
      throw new Error('should have thrown');
    } catch (err) {
      expect((err as HttpException).getStatus()).toBe(428);
    }
  });

  it.each(['abc', '-1', '1.5', '"3', '3 4', '1234567890'])(
    'answers 400 for %s',
    (header) => {
      expect(() => parseIfMatch(header)).toThrow(BadRequestException);
    },
  );
});

describe('TaskTransitionsService.transition', () => {
  it('moves the task, writes its activity, then the audit entry', async () => {
    const { service, tx, audit, eventBus } = setup();

    const result = await service.transition(user, 'task-1', dto, {
      ...opts,
      sourceIp: '10.0.0.1',
    });

    expect(result).toMatchObject({
      id: 'task-1',
      version: 4,
      status: { name: 'In Review' },
    });
    expect(tx.task.updateMany).toHaveBeenCalledWith({
      where: { id: 'task-1', version: 3, deletedAt: null },
      data: { statusId: inReview.id, version: { increment: 1 } },
    });
    expect(tx.activityEvent.create.mock.calls[0][0].data).toMatchObject({
      orgId: 'org-1',
      entityType: 'task',
      entityId: 'task-1',
      actorId: 'user-1',
      eventType: 'task.status_changed',
      beforeJson: { status: 'In Progress', version: 3 },
      afterJson: { status: 'In Review', version: 4 },
      metadata: { ruleId: 'rule-1', reason: null },
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: 'TASK_STATUS_CHANGED',
        affectedRecordId: 'task-1',
        sourceIp: '10.0.0.1',
        result: 'SUCCESS',
      }),
    );
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('checks the permission in the task’s project before anything else is read', async () => {
    const { service, prisma, access } = setup();
    access.assertCan.mockRejectedValue(new ForbiddenException());

    await expect(service.transition(user, 'task-1', dto, opts)).rejects.toThrow(
      ForbiddenException,
    );
    expect(access.assertCan).toHaveBeenCalledWith(
      user,
      'project-1',
      'task.status.change',
    );
    expect(prisma.status.findUnique).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses without If-Match only after permission, so a non-member learns nothing', async () => {
    const { service, access } = setup();
    expect(await statusOf(service.transition(user, 'task-1', dto, {}))).toBe(428);

    access.assertCan.mockRejectedValue(new ForbiddenException());
    expect(await statusOf(service.transition(user, 'task-1', dto, {}))).toBe(403);
  });

  it('answers 404 for a missing task, before any permission check', async () => {
    const { service, prisma, access } = setup();
    prisma.task.findFirst.mockResolvedValue(null);

    await expect(service.transition(user, 'task-1', dto, opts)).rejects.toThrow(
      NotFoundException,
    );
    expect(access.assertCan).not.toHaveBeenCalled();
  });

  it('answers 409 version_conflict for a stale If-Match, and writes nothing', async () => {
    const { service, prisma } = setup();

    const code = await codeOf(service.transition(user, 'task-1', dto, { ifMatch: '2' }));

    expect(code).toBe('version_conflict');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers 409 when the task changed between the read and the write', async () => {
    const { service, tx } = setup();
    tx.task.updateMany.mockResolvedValue({ count: 0 });

    expect(await codeOf(service.transition(user, 'task-1', dto, opts))).toBe(
      'version_conflict',
    );
    expect(tx.activityEvent.create).not.toHaveBeenCalled();
  });

  it('answers 400 for a status that does not exist or belongs to another workflow', async () => {
    const { service, prisma } = setup();
    prisma.status.findUnique.mockResolvedValue(null);
    await expect(service.transition(user, 'task-1', dto, opts)).rejects.toThrow(
      BadRequestException,
    );

    prisma.status.findUnique.mockResolvedValue({ ...inReview, workflowId: 'w2' });
    await expect(service.transition(user, 'task-1', dto, opts)).rejects.toThrow(
      BadRequestException,
    );
    expect(prisma.transitionRule.findFirst).not.toHaveBeenCalled();
  });

  it('answers 409 transition_not_allowed when no rule lists the move', async () => {
    const { service, prisma } = setup();
    prisma.transitionRule.findFirst.mockResolvedValue(null);

    expect(await codeOf(service.transition(user, 'task-1', dto, opts))).toBe(
      'transition_not_allowed',
    );
    expect(prisma.transitionRule.findFirst.mock.calls[0][0].where).toMatchObject({
      workflowId: 'w1',
      fromStatusId: inProgress.id,
      toStatusId: inReview.id,
      kind: 'TRANSITION',
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('needs a reason where the rule says so, and a blank one does not count', async () => {
    const { service, prisma, tx } = setup();
    prisma.transitionRule.findFirst.mockResolvedValue({ ...rule, requiresReason: true });

    for (const reason of [undefined, '', '   ']) {
      await expect(
        service.transition(user, 'task-1', { ...dto, reason }, opts),
      ).rejects.toThrow(UnprocessableEntityException);
    }
    expect(prisma.$transaction).not.toHaveBeenCalled();

    await service.transition(
      user,
      'task-1',
      { ...dto, reason: '  Needs rework  ' },
      opts,
    );
    expect(tx.activityEvent.create.mock.calls[0][0].data.metadata).toMatchObject({
      reason: 'Needs rework',
    });
  });

  it('refuses a done status from a task that is not waiting for approval', async () => {
    const { service, prisma } = setup();
    prisma.status.findUnique.mockResolvedValue(done);

    expect(
      await codeOf(service.transition(user, 'task-1', { statusId: done.id }, opts)),
    ).toBe('approval_required');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  describe('completing from the approval status (PR 7.3)', () => {
    const waiting = {
      ...task,
      status: { ...task.status, name: 'Awaiting Approval', isApproval: true },
    };
    const completed = { ...moved, statusId: done.id, status: done, completedAt: now };
    const complete = () => {
      const ctx = setup();
      ctx.prisma.task.findFirst.mockResolvedValue(waiting);
      ctx.prisma.status.findUnique.mockResolvedValue(done);
      ctx.tx.task.findUniqueOrThrow.mockResolvedValue(completed);
      return ctx;
    };

    it('completes the task and stamps completedAt when the latest request is approved', async () => {
      const { service, tx } = complete();
      tx.taskApprovalRequest.findFirst.mockResolvedValue({ status: 'APPROVED' });

      await service.transition(user, 'task-1', { statusId: done.id }, opts);

      expect(tx.taskApprovalRequest.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { taskId: 'task-1' },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        }),
      );
      expect(tx.task.updateMany.mock.calls[0][0].data).toMatchObject({
        statusId: done.id,
        completedAt: expect.any(Date),
      });
    });

    it.each([null, 'PENDING', 'REJECTED', 'CHANGES_REQUESTED', 'CANCELLED'])(
      'answers 409 approval_required when the latest request is %s, and writes no history',
      async (latest) => {
        const { service, tx, audit } = complete();
        tx.taskApprovalRequest.findFirst.mockResolvedValue(
          latest ? { status: latest } : null,
        );

        expect(
          await codeOf(service.transition(user, 'task-1', { statusId: done.id }, opts)),
        ).toBe('approval_required');
        expect(tx.activityEvent.create).not.toHaveBeenCalled();
        expect(audit.write).not.toHaveBeenCalled();
      },
    );

    it('answers 409 qa_required when QA is required and has not passed, and moves nothing', async () => {
      const { service, prisma, tx } = complete();
      tx.taskApprovalRequest.findFirst.mockResolvedValue({ status: 'APPROVED' });
      prisma.review.findFirst.mockImplementation(async ({ where }) =>
        where.reviewType === 'QA' ? { status: 'FAILED' } : { status: 'PASSED' },
      );

      expect(
        await codeOf(service.transition(user, 'task-1', { statusId: done.id }, opts)),
      ).toBe('qa_required');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it("completes from review when the project's gate rule needs no approval", async () => {
      const { service, prisma, tx } = setup();
      prisma.task.findFirst.mockResolvedValue({ ...task, taskTypeId: 'type-task' });
      prisma.status.findUnique.mockResolvedValue(done);
      prisma.gateRule.findUnique.mockResolvedValue({
        requiresQa: false,
        requiresReview: true,
        requiresApproval: false,
        approverUserId: null,
        approverRole: null,
      });

      await service.transition(user, 'task-1', { statusId: done.id }, opts);

      expect(tx.task.updateMany).toHaveBeenCalled();
      expect(tx.taskApprovalRequest.findFirst).not.toHaveBeenCalled();
    });

    it('does not stamp completedAt on a move that is not a completion', async () => {
      const { service, tx } = setup();

      await service.transition(user, 'task-1', dto, opts);

      expect(tx.task.updateMany.mock.calls[0][0].data).not.toHaveProperty('completedAt');
      expect(tx.taskApprovalRequest.findFirst).not.toHaveBeenCalled();
    });
  });

  it('asks for the rule’s own permission when it is a different one', async () => {
    const { service, prisma, access } = setup();
    prisma.transitionRule.findFirst.mockResolvedValue({
      ...rule,
      requiredPermission: 'task.reviewer.change',
    });

    await service.transition(user, 'task-1', dto, opts);

    expect(access.assertCan).toHaveBeenCalledWith(
      user,
      'project-1',
      'task.reviewer.change',
    );
  });

  it('still reports success when only the audit write fails', async () => {
    const { service, audit } = setup();
    audit.write.mockRejectedValue(new Error('audit down'));
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation();

    await expect(service.transition(user, 'task-1', dto, opts)).resolves.toMatchObject({
      version: 4,
    });
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });
});

describe('TaskTransitionsService idempotency', () => {
  const stored = { id: 'task-1', version: 4, status: { name: 'In Review' } };

  it('stores the reply with the change, under the user and the key', async () => {
    const { service, tx } = setup();

    await service.transition(user, 'task-1', dto, { ...opts, idempotencyKey: 'key-1' });

    expect(tx.idempotencyKey.create.mock.calls[0][0].data).toMatchObject({
      userId: 'user-1',
      endpoint: 'POST /tasks/{id}/transitions',
      key: 'key-1',
    });
  });

  it('returns the first reply for a repeat, without moving the task again', async () => {
    const first = setup();
    await first.service.transition(user, 'task-1', dto, {
      ...opts,
      idempotencyKey: 'key-1',
    });
    const requestHash = first.tx.idempotencyKey.create.mock.calls[0][0].data.requestHash;

    const again = setup();
    again.prisma.idempotencyKey.findUnique.mockResolvedValue({
      requestHash,
      responseBody: stored,
    });

    await expect(
      again.service.transition(user, 'task-1', dto, { ...opts, idempotencyKey: 'key-1' }),
    ).resolves.toEqual(stored);
    expect(again.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers 409 when the key was used with different details', async () => {
    const { service, prisma } = setup();
    prisma.idempotencyKey.findUnique.mockResolvedValue({
      requestHash: 'something else',
      responseBody: stored,
    });

    await expect(
      service.transition(user, 'task-1', dto, { ...opts, idempotencyKey: 'key-1' }),
    ).rejects.toThrow(ConflictException);
  });

  it('treats a different If-Match as different details', async () => {
    const first = setup();
    await first.service.transition(user, 'task-1', dto, {
      ifMatch: '3',
      idempotencyKey: 'k',
    });
    const hash3 = first.tx.idempotencyKey.create.mock.calls[0][0].data.requestHash;
    const second = setup();
    second.prisma.task.findFirst.mockResolvedValue({ ...task, version: 5 });
    await second.service.transition(user, 'task-1', dto, {
      ifMatch: '5',
      idempotencyKey: 'k',
    });

    expect(second.tx.idempotencyKey.create.mock.calls[0][0].data.requestHash).not.toBe(
      hash3,
    );
  });

  it('returns the winner’s reply when the same request was handled a moment earlier', async () => {
    const first = setup();
    await first.service.transition(user, 'task-1', dto, { ...opts, idempotencyKey: 'k' });
    const hash = first.tx.idempotencyKey.create.mock.calls[0][0].data.requestHash;

    const { service, prisma, tx } = setup();
    tx.task.updateMany.mockResolvedValue({ count: 0 });
    prisma.idempotencyKey.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ requestHash: hash, responseBody: stored });

    await expect(
      service.transition(user, 'task-1', dto, { ...opts, idempotencyKey: 'k' }),
    ).resolves.toEqual(stored);
  });

  it('refuses a key that is empty or over 100 characters', async () => {
    const { service } = setup();

    for (const idempotencyKey of ['', 'x'.repeat(101)]) {
      await expect(
        service.transition(user, 'task-1', dto, { ...opts, idempotencyKey }),
      ).rejects.toThrow(BadRequestException);
    }
  });

  it('does not use up a key on a refused request', async () => {
    const { service, prisma, tx } = setup();
    prisma.transitionRule.findFirst.mockResolvedValue(null);

    await expect(
      service.transition(user, 'task-1', dto, { ...opts, idempotencyKey: 'k' }),
    ).rejects.toThrow(ConflictException);
    expect(tx.idempotencyKey.create).not.toHaveBeenCalled();
  });
});

describe('TaskTransitionsService cancel and reopen', () => {
  const cancelled = {
    id: 's-cancelled',
    name: 'Cancelled',
    category: 'CLOSED',
    workflowId: 'w1',
  };
  const cancelRule = {
    id: 'rule-cancel',
    requiresReason: true,
    requiredPermission: 'task.cancel',
    toStatus: cancelled,
  };
  const reopenRule = {
    id: 'rule-reopen',
    requiresReason: true,
    requiredPermission: 'task.reopen',
    toStatus: inProgress,
  };
  const reason = { reason: 'No longer needed' };
  const creator = { userId: 'creator-1', roles: ['EMPLOYEE'], sessionId: 's-1' } as never;
  const assignee = {
    userId: 'assignee-1',
    roles: ['EMPLOYEE'],
    sessionId: 's-1',
  } as never;

  function setupCancel() {
    const parts = setup();
    parts.prisma.transitionRule.findFirst.mockResolvedValue(cancelRule);
    parts.tx.task.findUniqueOrThrow.mockResolvedValue({ ...moved, status: cancelled });
    return parts;
  }
  function setupReopen() {
    const parts = setup();
    parts.prisma.task.findFirst.mockResolvedValue({
      ...task,
      status: { ...done },
      statusId: done.id,
    });
    parts.prisma.transitionRule.findFirst.mockResolvedValue(reopenRule);
    parts.tx.task.findUniqueOrThrow.mockResolvedValue({ ...moved, status: inProgress });
    return parts;
  }

  it('cancels: new status from the rule, the time and reason kept, activity and audit written', async () => {
    const { service, prisma, tx, access, audit, eventBus } = setupCancel();

    const result = await service.cancel(creator, 'task-1', reason, {
      ...opts,
      sourceIp: 'ip',
    });

    expect(result.status.name).toBe('Cancelled');
    expect(access.assertCan).toHaveBeenCalledWith(creator, 'project-1', 'task.cancel');
    expect(prisma.transitionRule.findFirst.mock.calls[0][0]).toMatchObject({
      where: { workflowId: 'w1', fromStatusId: inProgress.id, kind: 'CANCEL' },
    });
    const data = tx.task.updateMany.mock.calls[0][0].data;
    expect(data).toMatchObject({
      statusId: 's-cancelled',
      version: { increment: 1 },
      cancelReason: 'No longer needed',
    });
    expect(data.cancelledAt).toBeInstanceOf(Date);
    expect(data).not.toHaveProperty('reopenCount');
    expect(tx.activityEvent.create.mock.calls[0][0].data).toMatchObject({
      eventType: 'task.cancelled',
      metadata: { ruleId: 'rule-cancel', reason: 'No longer needed' },
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: 'TASK_CANCELLED',
        newValue: expect.objectContaining({ reason: 'No longer needed' }),
      }),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventName: 'task.cancelled',
        recordId: 'task-1',
        actorId: 'creator-1',
        orgId: 'org-1',
        payload: { taskId: 'task-1', assigneeId: 'assignee-1', createdBy: 'creator-1' },
      }),
    );
  });

  it('reopens: clears the finish and cancel marks and counts the reopening', async () => {
    const { service, access, tx, audit, eventBus } = setupReopen();

    await service.reopen(creator, 'task-1', reason, opts);

    expect(access.assertCan).toHaveBeenCalledWith(creator, 'project-1', 'task.reopen');
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventName: 'task.reopened',
        recordId: 'task-1',
        orgId: 'org-1',
      }),
    );
    expect(tx.task.updateMany.mock.calls[0][0].data).toEqual({
      statusId: inProgress.id,
      version: { increment: 1 },
      completedAt: null,
      cancelledAt: null,
      cancelReason: null,
      reopenCount: { increment: 1 },
    });
    expect(tx.activityEvent.create.mock.calls[0][0].data).toMatchObject({
      eventType: 'task.reopened',
      beforeJson: { status: 'Done' },
      afterJson: { status: 'In Progress' },
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'TASK_REOPENED' }),
    );
  });

  it.each(['cancel', 'reopen'] as const)(
    'needs a reason to %s: missing, empty and blank give 422',
    async (action) => {
      const { service, prisma } = action === 'cancel' ? setupCancel() : setupReopen();

      for (const body of [{}, { reason: '' }, { reason: '   ' }]) {
        await expect(service[action](creator, 'task-1', body, opts)).rejects.toThrow(
          UnprocessableEntityException,
        );
      }
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['cancel', 'a done task'],
    ['reopen', 'a task that is not done or cancelled'],
  ] as const)('answers 409 transition_not_allowed to %s %s', async (action, _what) => {
    const { service, prisma } = setup();
    prisma.transitionRule.findFirst.mockResolvedValue(null);

    expect(await codeOf(service[action](creator, 'task-1', reason, opts))).toBe(
      'transition_not_allowed',
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  describe('condition C1', () => {
    it.each([
      ['the creator', creator],
      ['the assignee', assignee],
    ])('lets %s cancel without being a lead', async (_who, actor) => {
      const { service, access, tx } = setupCancel();

      await service.cancel(actor, 'task-1', reason, opts);

      expect(access.isLead).not.toHaveBeenCalled();
      expect(tx.task.updateMany).toHaveBeenCalled();
    });

    it('refuses a member who neither created nor holds the task', async () => {
      const { service, prisma, access } = setupCancel();

      await expect(service.cancel(user, 'task-1', reason, opts)).rejects.toThrow(
        ForbiddenException,
      );
      expect(access.isLead).toHaveBeenCalledWith(user, 'project-1');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('refuses a non-owner reopening, too', async () => {
      const { service, prisma } = setupReopen();

      await expect(service.reopen(user, 'task-1', reason, opts)).rejects.toThrow(
        ForbiddenException,
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('lets a lead cancel or reopen any task', async () => {
      const cancelParts = setupCancel();
      cancelParts.access.isLead.mockResolvedValue(true);
      await cancelParts.service.cancel(user, 'task-1', reason, opts);
      expect(cancelParts.tx.task.updateMany).toHaveBeenCalled();

      const reopenParts = setupReopen();
      reopenParts.access.isLead.mockResolvedValue(true);
      await reopenParts.service.reopen(user, 'task-1', reason, opts);
      expect(reopenParts.tx.task.updateMany).toHaveBeenCalled();
    });

    it('does not apply to an ordinary transition', async () => {
      const { service, access } = setup();

      await service.transition(user, 'task-1', dto, opts);

      expect(access.isLead).not.toHaveBeenCalled();
    });

    it('checks the project permission before it looks at who owns the task', async () => {
      const { service, access } = setupCancel();
      access.assertCan.mockRejectedValue(new ForbiddenException());

      await expect(service.cancel(creator, 'task-1', reason, opts)).rejects.toThrow(
        ForbiddenException,
      );
      expect(access.isLead).not.toHaveBeenCalled();
    });
  });

  it.each(['cancel', 'reopen'] as const)(
    '%s needs If-Match (428) and refuses a stale one (409)',
    async (action) => {
      const { service } =
        action === 'cancel'
          ? { service: setupCancel().service }
          : { service: setupReopen().service };

      expect(await statusOf(service[action](creator, 'task-1', reason, {}))).toBe(428);
      expect(
        await codeOf(service[action](creator, 'task-1', reason, { ifMatch: '1' })),
      ).toBe('version_conflict');
    },
  );

  it('keeps a separate idempotency key space for each route', async () => {
    const cancelParts = setupCancel();
    await cancelParts.service.cancel(creator, 'task-1', reason, {
      ...opts,
      idempotencyKey: 'k',
    });
    const reopenParts = setupReopen();
    await reopenParts.service.reopen(creator, 'task-1', reason, {
      ...opts,
      idempotencyKey: 'k',
    });

    expect(cancelParts.tx.idempotencyKey.create.mock.calls[0][0].data.endpoint).toBe(
      'POST /tasks/{id}/cancel',
    );
    expect(reopenParts.tx.idempotencyKey.create.mock.calls[0][0].data.endpoint).toBe(
      'POST /tasks/{id}/reopen',
    );
  });
});
