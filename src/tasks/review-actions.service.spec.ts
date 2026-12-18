import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import { encodeCursor } from './cursor';
import { ReviewActionsService } from './review-actions.service';

const now = new Date('2026-12-18T08:00:00Z');
const reviewRow = {
  id: '11111111-1111-4111-8111-111111111111',
  taskId: 'task-1',
  reviewType: 'TECHNICAL',
  reviewerId: 'reviewer-1',
  status: 'PENDING',
  summary: null,
  createdBy: 'creator-1',
  createdAt: now,
  completedAt: null,
  completedBy: null,
  task: {
    id: 'task-1',
    orgId: 'org-1',
    projectId: 'project-1',
    title: 'The report',
    assigneeId: 'assignee-1',
    reviewerId: 'reviewer-1',
    statusId: 'status-review',
    version: 4,
    status: {
      id: 'status-review',
      name: 'In Review',
      category: 'ACTIVE',
      workflowId: 'wf-1',
      isReview: true,
      isApproval: false,
    },
  },
};
const decided = (extra: object) => ({ ...reviewRow, ...extra });
const commentRow = {
  id: '22222222-2222-4222-8222-222222222222',
  reviewId: reviewRow.id,
  parentId: null,
  authorId: 'reviewer-1',
  body: 'Looks fine',
  createdAt: now,
};
const asUser = (userId: string) =>
  ({ userId, roles: ['EMPLOYEE'], sessionId: 's' }) as never;
const perms = (...codes: string[]) => ({
  isAdmin: false,
  isMember: true,
  permissions: new Set(codes),
});
const status = (promise: Promise<unknown>) =>
  promise.then(
    () => 0,
    (err: HttpException) => err.getStatus(),
  );

function setup() {
  const tx = {
    review: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn(),
    },
    reviewComment: { create: jest.fn().mockResolvedValue(commentRow) },
    activityEvent: { create: jest.fn() },
    idempotencyKey: { create: jest.fn() },
  };
  const prisma = {
    review: { findFirst: jest.fn().mockResolvedValue(reviewRow) },
    reviewComment: { findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    projectMember: { findUnique: jest.fn().mockResolvedValue({ role: 'MEMBER' }) },
    status: { findFirst: jest.fn() },
    idempotencyKey: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn((work: (client: typeof tx) => unknown) =>
      work(tx),
    ) as jest.Mock,
  };
  const access = {
    resolve: jest
      .fn()
      .mockResolvedValue(
        perms(
          'review.complete',
          'review.create',
          'review.comment',
          'approval.request.create',
        ),
      ),
    assertCan: jest.fn().mockResolvedValue(undefined),
  };
  const audit = { write: jest.fn() };
  const notifications = { publish: jest.fn() };
  const approvals = {
    handOff: jest.fn().mockResolvedValue({ id: 'approval-1', approverId: 'manager-1' }),
    checkApprover: jest.fn().mockResolvedValue(undefined),
    checkDueAt: jest.fn().mockReturnValue(new Date('2027-01-01T00:00:00Z')),
    afterRequest: jest.fn(),
  };
  const gates = { assertReadyForApproval: jest.fn().mockResolvedValue(undefined) };
  prisma.status.findFirst.mockResolvedValue({
    id: 'status-approval',
    name: 'Awaiting Approval',
  });
  const service = new ReviewActionsService(
    prisma as never,
    access as never,
    audit,
    notifications,
    approvals as never,
    gates as never,
  );
  return { service, prisma, tx, access, audit, notifications, approvals, gates };
}

describe('ReviewActionsService.complete', () => {
  const dto = { status: 'PASSED', summary: 'All good' } as never;

  it('records the outcome for the named reviewer, with activity, audit and a notice', async () => {
    const { service, tx, audit, notifications } = setup();
    tx.review.findUniqueOrThrow.mockResolvedValue(
      decided({ status: 'PASSED', summary: 'All good', completedBy: 'reviewer-1' }),
    );

    const result = await service.complete(asUser('reviewer-1'), reviewRow.id, dto, {
      sourceIp: 'ip',
    });

    expect(tx.review.updateMany).toHaveBeenCalledWith({
      where: { id: reviewRow.id, status: 'PENDING' },
      data: expect.objectContaining({
        status: 'PASSED',
        summary: 'All good',
        completedBy: 'reviewer-1',
      }),
    });
    expect(result).toMatchObject({ status: 'PASSED', completedBy: 'reviewer-1' });
    expect(tx.activityEvent.create.mock.calls[0][0].data).toMatchObject({
      entityId: 'task-1',
      eventType: 'task.review_completed',
      metadata: { reviewId: reviewRow.id, override: false },
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'REVIEW_COMPLETED', sourceIp: 'ip' }),
    );
    expect(notifications.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientUserId: 'creator-1',
        category: 'PROJECT_UPDATE',
      }),
    );
  });

  it('C4: refuses someone who is not the reviewer, and writes nothing', async () => {
    const { service, prisma } = setup();

    await expect(service.complete(asUser('peer'), reviewRow.id, dto)).rejects.toThrow(
      ForbiddenException,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('C4: lets an admin complete it, audited as an override', async () => {
    const { service, access, tx, audit } = setup();
    access.resolve.mockResolvedValue({
      isAdmin: true,
      isMember: false,
      permissions: new Set(),
    });
    tx.review.findUniqueOrThrow.mockResolvedValue(decided({ status: 'PASSED' }));

    await service.complete(asUser('admin'), reviewRow.id, dto);

    expect(tx.activityEvent.create.mock.calls[0][0].data.metadata).toMatchObject({
      override: true,
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'REVIEW_COMPLETED_OVERRIDE' }),
    );
  });

  it('refuses the named reviewer once they lack review.complete (a viewer)', async () => {
    const { service, access } = setup();
    access.resolve.mockResolvedValue(perms('review.read'));

    await expect(
      service.complete(asUser('reviewer-1'), reviewRow.id, dto),
    ).rejects.toThrow(ForbiddenException);
  });

  it.each(['PASSED', 'FAILED', 'PASSED_WITH_NOTES', 'CANCELLED'])(
    'answers 409 review_not_pending for a review that is %s',
    async (current) => {
      const { service, prisma, tx } = setup();
      prisma.review.findFirst.mockResolvedValue(decided({ status: current }));

      let error: HttpException | undefined;
      await service
        .complete(asUser('reviewer-1'), reviewRow.id, dto)
        .catch((e) => (error = e));

      expect(error?.getStatus()).toBe(409);
      expect(JSON.stringify(error?.getResponse())).toContain('review_not_pending');
      expect(tx.review.updateMany).not.toHaveBeenCalled();
    },
  );

  it('answers 409 and writes nothing when another completion won the race', async () => {
    const { service, tx, audit, notifications } = setup();
    tx.review.updateMany.mockResolvedValue({ count: 0 });

    expect(await status(service.complete(asUser('reviewer-1'), reviewRow.id, dto))).toBe(
      409,
    );
    expect(tx.activityEvent.create).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
    expect(notifications.publish).not.toHaveBeenCalled();
  });

  it('answers 404 for a missing review before any permission check', async () => {
    const { service, prisma, access } = setup();
    prisma.review.findFirst.mockResolvedValue(null);

    await expect(service.complete(asUser('reviewer-1'), 'x', dto)).rejects.toThrow(
      NotFoundException,
    );
    expect(access.resolve).not.toHaveBeenCalled();
  });

  it('does not notify the requester when they complete it themselves', async () => {
    const { service, prisma, tx, notifications } = setup();
    prisma.review.findFirst.mockResolvedValue(decided({ reviewerId: 'creator-1' }));
    tx.review.findUniqueOrThrow.mockResolvedValue(decided({ status: 'PASSED' }));

    await service.complete(asUser('creator-1'), reviewRow.id, dto);

    expect(notifications.publish).not.toHaveBeenCalled();
  });

  it('still succeeds when the audit write and the notification fail', async () => {
    const { service, tx, audit, notifications } = setup();
    tx.review.findUniqueOrThrow.mockResolvedValue(decided({ status: 'PASSED' }));
    audit.write.mockRejectedValue(new Error('down'));
    notifications.publish.mockRejectedValue(new Error('down'));
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation();

    await expect(
      service.complete(asUser('reviewer-1'), reviewRow.id, dto),
    ).resolves.toMatchObject({ status: 'PASSED' });
    expect(logged).toHaveBeenCalledTimes(2);
    logged.mockRestore();
  });
});

describe('ReviewActionsService.complete: hand-off to an approver', () => {
  const handOffDto = {
    status: 'PASSED',
    summary: 'All good',
    approverId: 'manager-1',
    approvalDueAt: '2027-01-01T00:00:00Z',
  } as never;
  const decidedRow = decided({ status: 'PASSED' });

  it('creates the approval request and moves the task inside the review transaction', async () => {
    const { service, tx, approvals, audit } = setup();
    tx.review.findUniqueOrThrow.mockResolvedValue(decidedRow);

    const result = await service.complete(asUser('reviewer-1'), reviewRow.id, handOffDto);

    expect(approvals.checkApprover).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'project-1' }),
      'reviewer-1',
      'manager-1',
      ['reviewer-1'],
    );
    expect(approvals.handOff).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        requestedBy: 'reviewer-1',
        approverId: 'manager-1',
        reviewId: reviewRow.id,
        approvalStatusId: 'status-approval',
      }),
    );
    expect(result.approval).toMatchObject({ id: 'approval-1' });
    expect(approvals.afterRequest).toHaveBeenCalled();
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        newValue: expect.objectContaining({ approvalId: 'approval-1' }),
      }),
    );
  });

  it('records only the outcome when no approver is given', async () => {
    const { service, tx, approvals } = setup();
    tx.review.findUniqueOrThrow.mockResolvedValue(decidedRow);

    const result = await service.complete(asUser('reviewer-1'), reviewRow.id, {
      status: 'PASSED',
      summary: 'ok',
    } as never);

    expect(approvals.handOff).not.toHaveBeenCalled();
    expect(result.approval).toBeNull();
  });

  it('writes nothing when the hand-off fails inside the transaction', async () => {
    const { service, tx, approvals, audit, notifications } = setup();
    tx.review.findUniqueOrThrow.mockResolvedValue(decidedRow);
    approvals.handOff.mockRejectedValue(new ConflictException('pending'));

    await expect(
      service.complete(asUser('reviewer-1'), reviewRow.id, handOffDto),
    ).rejects.toThrow(ConflictException);
    expect(audit.write).not.toHaveBeenCalled();
    expect(notifications.publish).not.toHaveBeenCalled();
    expect(approvals.afterRequest).not.toHaveBeenCalled();
  });

  it.each([
    [
      'approverId without a deadline',
      { status: 'PASSED', summary: 's', approverId: 'm' },
    ],
    [
      'a deadline without an approver',
      { status: 'PASSED', summary: 's', approvalDueAt: '2027-01-01T00:00:00Z' },
    ],
    [
      'a failed review',
      {
        status: 'FAILED',
        summary: 's',
        approverId: 'm',
        approvalDueAt: '2027-01-01T00:00:00Z',
      },
    ],
  ])('answers 400 for %s', async (_n, dto) => {
    const { service, prisma } = setup();

    await expect(
      service.complete(asUser('reviewer-1'), reviewRow.id, dto as never),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers 409 approval_not_allowed when the task is not in review', async () => {
    const { service, prisma } = setup();
    prisma.review.findFirst.mockResolvedValue({
      ...reviewRow,
      task: { ...reviewRow.task, status: { ...reviewRow.task.status, isReview: false } },
    });

    let error: HttpException | undefined;
    await service
      .complete(asUser('reviewer-1'), reviewRow.id, handOffDto)
      .catch((e) => (error = e));

    expect(error?.getStatus()).toBe(409);
    expect(JSON.stringify(error?.getResponse())).toContain('approval_not_allowed');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('checks the gates inside the transaction, after the outcome is saved and before the request', async () => {
    const { service, tx, approvals, gates } = setup();
    tx.review.findUniqueOrThrow.mockResolvedValue(decidedRow);
    const order: string[] = [];
    tx.review.updateMany.mockImplementation(
      async () => (order.push('outcome'), { count: 1 }),
    );
    gates.assertReadyForApproval.mockImplementation(async () => void order.push('gates'));
    approvals.handOff.mockImplementation(
      async () => (order.push('request'), { id: 'a1' }),
    );

    await service.complete(asUser('reviewer-1'), reviewRow.id, handOffDto);

    expect(order).toEqual(['outcome', 'gates', 'request']);
    expect(gates.assertReadyForApproval).toHaveBeenCalledWith(tx, reviewRow.task);
  });

  it('writes nothing after the transaction when a gate refuses (qa_required)', async () => {
    const { service, tx, approvals, audit, gates } = setup();
    tx.review.findUniqueOrThrow.mockResolvedValue(decidedRow);
    gates.assertReadyForApproval.mockRejectedValue(new ConflictException('qa_required'));

    await expect(
      service.complete(asUser('reviewer-1'), reviewRow.id, handOffDto),
    ).rejects.toThrow(ConflictException);
    expect(approvals.handOff).not.toHaveBeenCalled();
    expect(audit.write).not.toHaveBeenCalled();
  });

  it('hands off from the QA status too', async () => {
    const { service, prisma, tx, approvals } = setup();
    prisma.review.findFirst.mockResolvedValue({
      ...reviewRow,
      reviewType: 'QA',
      task: {
        ...reviewRow.task,
        status: { ...reviewRow.task.status, name: 'QA', isReview: false, isQa: true },
      },
    });
    tx.review.findUniqueOrThrow.mockResolvedValue(decidedRow);

    await service.complete(asUser('reviewer-1'), reviewRow.id, handOffDto);

    expect(approvals.handOff).toHaveBeenCalled();
  });

  it('answers 409 when the workflow has no approval status', async () => {
    const { service, prisma } = setup();
    prisma.status.findFirst.mockResolvedValue(null);

    expect(
      await status(service.complete(asUser('reviewer-1'), reviewRow.id, handOffDto)),
    ).toBe(409);
  });

  it('refuses a reviewer who lacks approval.request.create, an admin passes', async () => {
    const { service, access } = setup();
    access.resolve.mockResolvedValue(perms('review.complete'));

    await expect(
      service.complete(asUser('reviewer-1'), reviewRow.id, handOffDto),
    ).rejects.toThrow(ForbiddenException);
  });

  it('refuses a bad approver before writing anything', async () => {
    const { service, approvals, prisma } = setup();
    approvals.checkApprover.mockRejectedValue(new UnprocessableEntityException('no'));

    await expect(
      service.complete(asUser('reviewer-1'), reviewRow.id, handOffDto),
    ).rejects.toThrow(UnprocessableEntityException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('ReviewActionsService.cancel', () => {
  const dto = { reason: 'Wrong reviewer' };

  it('lets the requester cancel, keeping the reason, and notifies the reviewer', async () => {
    const { service, tx, audit, notifications } = setup();
    tx.review.findUniqueOrThrow.mockResolvedValue(
      decided({
        status: 'CANCELLED',
        summary: 'Wrong reviewer',
        completedBy: 'creator-1',
      }),
    );

    const result = await service.cancel(asUser('creator-1'), reviewRow.id, dto);

    expect(tx.review.updateMany).toHaveBeenCalledWith({
      where: { id: reviewRow.id, status: 'PENDING' },
      data: expect.objectContaining({ status: 'CANCELLED', summary: 'Wrong reviewer' }),
    });
    expect(result.status).toBe('CANCELLED');
    expect(tx.activityEvent.create.mock.calls[0][0].data).toMatchObject({
      eventType: 'task.review_cancelled',
      metadata: { reviewId: reviewRow.id, reason: 'Wrong reviewer', override: false },
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'REVIEW_CANCELLED' }),
    );
    expect(notifications.publish).toHaveBeenCalledWith(
      expect.objectContaining({ recipientUserId: 'reviewer-1' }),
    );
  });

  it('lets a project admin cancel someone else’s review, audited as an override', async () => {
    const { service, prisma, tx, audit } = setup();
    prisma.projectMember.findUnique.mockResolvedValue({ role: 'ADMIN' });
    tx.review.findUniqueOrThrow.mockResolvedValue(decided({ status: 'CANCELLED' }));

    await service.cancel(asUser('lead'), reviewRow.id, dto);

    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'REVIEW_CANCELLED_OVERRIDE' }),
    );
  });

  it('lets an admin cancel it without being a member', async () => {
    const { service, access, tx } = setup();
    access.resolve.mockResolvedValue({
      isAdmin: true,
      isMember: false,
      permissions: new Set(),
    });
    tx.review.findUniqueOrThrow.mockResolvedValue(decided({ status: 'CANCELLED' }));

    await expect(
      service.cancel(asUser('admin'), reviewRow.id, dto),
    ).resolves.toBeDefined();
  });

  it('refuses a member who did not request it and is not a project admin', async () => {
    const { service, prisma } = setup();

    await expect(service.cancel(asUser('peer'), reviewRow.id, dto)).rejects.toThrow(
      ForbiddenException,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses the requester once they lack review.create', async () => {
    const { service, access } = setup();
    access.resolve.mockResolvedValue(perms('review.read'));

    await expect(service.cancel(asUser('creator-1'), reviewRow.id, dto)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it.each([undefined, '', '   '])('answers 422 for the reason %p', async (reason) => {
    const { service, prisma } = setup();

    await expect(
      service.cancel(asUser('creator-1'), reviewRow.id, { reason }),
    ).rejects.toThrow(UnprocessableEntityException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers 409 for a review that is no longer pending, and for a lost race', async () => {
    const { service, prisma, tx } = setup();
    prisma.review.findFirst.mockResolvedValue(decided({ status: 'PASSED' }));
    expect(await status(service.cancel(asUser('creator-1'), reviewRow.id, dto))).toBe(
      409,
    );

    prisma.review.findFirst.mockResolvedValue(reviewRow);
    tx.review.updateMany.mockResolvedValue({ count: 0 });
    expect(await status(service.cancel(asUser('creator-1'), reviewRow.id, dto))).toBe(
      409,
    );
    expect(tx.activityEvent.create).not.toHaveBeenCalled();
  });
});

describe('ReviewActionsService.comment', () => {
  const dto = { body: 'Looks fine' } as never;
  const hash = (parent: string | null) =>
    createHash('sha256')
      .update(JSON.stringify([reviewRow.id, 'Looks fine', parent]))
      .digest('hex');

  it('saves the comment with its activity, and notifies the other side', async () => {
    const { service, tx, access, notifications } = setup();

    const result = await service.comment(asUser('reviewer-1'), reviewRow.id, dto);

    expect(access.assertCan).toHaveBeenCalledWith(
      expect.anything(),
      'project-1',
      'review.comment',
    );
    expect(tx.reviewComment.create).toHaveBeenCalledWith({
      data: {
        reviewId: reviewRow.id,
        parentId: undefined,
        authorId: 'reviewer-1',
        body: 'Looks fine',
      },
    });
    expect(result).toMatchObject({ id: commentRow.id, parentId: null });
    expect(tx.activityEvent.create.mock.calls[0][0].data.eventType).toBe(
      'task.review_commented',
    );
    expect(notifications.publish).toHaveBeenCalledWith(
      expect.objectContaining({ recipientUserId: 'creator-1' }),
    );
  });

  it('tells the reviewer when someone else comments', async () => {
    const { service, notifications } = setup();

    await service.comment(asUser('creator-1'), reviewRow.id, dto);

    expect(notifications.publish).toHaveBeenCalledWith(
      expect.objectContaining({ recipientUserId: 'reviewer-1' }),
    );
  });

  it('refuses without review.comment, and for a missing review', async () => {
    const { service, access, prisma } = setup();
    access.assertCan.mockRejectedValue(new ForbiddenException());
    await expect(service.comment(asUser('x'), reviewRow.id, dto)).rejects.toThrow(
      ForbiddenException,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();

    prisma.review.findFirst.mockResolvedValue(null);
    await expect(service.comment(asUser('x'), 'nope', dto)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('answers 400 when the parent is not a comment on this review', async () => {
    const { service, prisma } = setup();
    prisma.reviewComment.findFirst.mockResolvedValue(null);

    await expect(
      service.comment(asUser('reviewer-1'), reviewRow.id, {
        body: 'Looks fine',
        parentId: commentRow.id,
      } as never),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.reviewComment.findFirst).toHaveBeenCalledWith({
      where: { id: commentRow.id, reviewId: reviewRow.id },
      select: { id: true },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('replays a stored comment for the same key, and refuses other details with 409', async () => {
    const { service, prisma } = setup();
    prisma.idempotencyKey.findUnique.mockResolvedValue({
      requestHash: hash(null),
      responseBody: { id: 'stored' },
    });
    await expect(
      service.comment(asUser('reviewer-1'), reviewRow.id, dto, { idempotencyKey: 'k' }),
    ).resolves.toEqual({ id: 'stored' });
    expect(prisma.$transaction).not.toHaveBeenCalled();

    prisma.idempotencyKey.findUnique.mockResolvedValue({
      requestHash: 'other',
      responseBody: {},
    });
    await expect(
      service.comment(asUser('reviewer-1'), reviewRow.id, dto, { idempotencyKey: 'k' }),
    ).rejects.toThrow(ConflictException);
  });

  it('answers 400 for a bad Idempotency-Key', async () => {
    const { service } = setup();

    await expect(
      service.comment(asUser('x'), reviewRow.id, dto, { idempotencyKey: '' }),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('ReviewActionsService.listComments', () => {
  it('lists oldest first with a next_cursor only when more follow', async () => {
    const { service, prisma, access } = setup();
    const rows = [1, 2, 3].map((n) => ({
      ...commentRow,
      id: `00000000-0000-4000-8000-00000000000${n}`,
    }));
    prisma.reviewComment.findMany.mockResolvedValue(rows);

    const page = await service.listComments(asUser('x'), reviewRow.id, { limit: 2 });

    expect(access.assertCan).toHaveBeenCalledWith(
      expect.anything(),
      'project-1',
      'review.read',
    );
    expect(prisma.reviewComment.findMany.mock.calls[0][0].orderBy).toEqual([
      { createdAt: 'asc' },
      { id: 'asc' },
    ]);
    expect(page.data).toHaveLength(2);
    expect(page.next_cursor).toBe(encodeCursor(rows[1].id));
  });

  it('answers 400 for a cursor that is not a comment on this review', async () => {
    const { service, prisma } = setup();
    prisma.reviewComment.findFirst.mockResolvedValue(null);

    await expect(
      service.listComments(asUser('x'), reviewRow.id, {
        cursor: encodeCursor(commentRow.id),
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
