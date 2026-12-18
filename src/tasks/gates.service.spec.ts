import { HttpException } from '@nestjs/common';
import { DEFAULT_QA_TYPE_CODES, defaultGate, GatesService } from './gates.service';

const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => '',
    (err: HttpException) => (err.getResponse() as { error?: string }).error,
  );

function setup() {
  const db = {
    gateRule: { findUnique: jest.fn().mockResolvedValue(null) },
    taskType: { findUnique: jest.fn().mockResolvedValue({ code: 'feature' }) },
    review: { findFirst: jest.fn().mockResolvedValue({ status: 'PASSED' }) },
    taskApprovalRequest: {
      findFirst: jest.fn().mockResolvedValue({ status: 'APPROVED' }),
    },
    activityEvent: { findFirst: jest.fn().mockResolvedValue(null) },
  };
  return { db, gates: new GatesService(db as never) };
}
const task = { id: 't1', projectId: 'p1', taskTypeId: 'type-1' };
const waiting = { ...task, status: { isApproval: true } };

describe('GatesService', () => {
  describe('defaults', () => {
    it.each(['feature', 'bug', 'release'])(
      'needs QA, review and approval for %s',
      (code) => {
        expect(defaultGate(code)).toMatchObject({
          requiresQa: true,
          requiresReview: true,
          requiresApproval: true,
          configured: false,
        });
      },
    );

    it('does not need QA for a plain task, but still review and approval', () => {
      expect(defaultGate('task')).toMatchObject({
        requiresQa: false,
        requiresReview: true,
        requiresApproval: true,
      });
    });

    it('needs every gate for a task with no type, or an unknown type (N6)', async () => {
      expect(defaultGate(null)).toMatchObject({
        requiresQa: true,
        requiresApproval: true,
      });
      const { gates, db } = setup();
      expect(
        (await gates.gateFor({ projectId: 'p1', taskTypeId: null })).requiresQa,
      ).toBe(true);
      expect(db.gateRule.findUnique).not.toHaveBeenCalled();
      db.taskType.findUnique.mockResolvedValue(null);
      expect((await gates.gateFor(task)).requiresQa).toBe(true);
    });

    it('lists exactly the three types the lead named', () => {
      expect([...DEFAULT_QA_TYPE_CODES].sort()).toEqual(['bug', 'feature', 'release']);
    });
  });

  it("uses the project's gate rule when there is one", async () => {
    const { gates, db } = setup();
    db.gateRule.findUnique.mockResolvedValue({
      requiresQa: false,
      requiresReview: false,
      requiresApproval: false,
      approverUserId: 'u1',
      approverRole: null,
    });

    expect(await gates.gateFor(task)).toEqual({
      requiresQa: false,
      requiresReview: false,
      requiresApproval: false,
      approverUserId: 'u1',
      approverRole: null,
      configured: true,
    });
    expect(db.gateRule.findUnique).toHaveBeenCalledWith({
      where: { projectId_taskTypeId: { projectId: 'p1', taskTypeId: 'type-1' } },
    });
  });

  describe('latestPassed', () => {
    it.each([
      ['PASSED', true],
      ['PASSED_WITH_NOTES', true],
      ['FAILED', false],
      ['PENDING', false],
    ])('reads a latest review that is %s as %s', async (status, expected) => {
      const { gates, db } = setup();
      db.review.findFirst.mockResolvedValue({ status });
      expect(await gates.latestPassed(db as never, 't1', true)).toBe(expected);
    });

    it('never counts a missing review as a pass', async () => {
      const { gates, db } = setup();
      db.review.findFirst.mockResolvedValue(null);
      expect(await gates.latestPassed(db as never, 't1', true)).toBe(false);
    });

    it('looks at the newest non-cancelled review of the kind asked for', async () => {
      const { gates, db } = setup();
      await gates.latestPassed(db as never, 't1', true);
      await gates.latestPassed(db as never, 't1', false);
      expect(db.review.findFirst.mock.calls.map((c) => c[0].where)).toEqual([
        { taskId: 't1', status: { not: 'CANCELLED' }, reviewType: 'QA' },
        { taskId: 't1', status: { not: 'CANCELLED' }, reviewType: { not: 'QA' } },
      ]);
      expect(db.review.findFirst.mock.calls[0][0].orderBy).toEqual([
        { createdAt: 'desc' },
        { id: 'desc' },
      ]);
    });
  });

  describe('assertCanComplete', () => {
    it('passes when every gate is met', async () => {
      const { gates, db } = setup();
      await expect(
        gates.assertCanComplete(db as never, waiting),
      ).resolves.toBeUndefined();
    });

    it('answers approval_required outside the approval status, even with an approved request', async () => {
      const { gates, db } = setup();
      expect(
        await codeOf(
          gates.assertCanComplete(db as never, {
            ...task,
            status: { isApproval: false },
          }),
        ),
      ).toBe('approval_required');
    });

    it.each([null, 'PENDING', 'REJECTED'])(
      'answers approval_required when the latest approval is %s',
      async (status) => {
        const { gates, db } = setup();
        db.taskApprovalRequest.findFirst.mockResolvedValue(status ? { status } : null);
        expect(await codeOf(gates.assertCanComplete(db as never, waiting))).toBe(
          'approval_required',
        );
      },
    );

    it('answers qa_required (T-11) when QA is required and the latest QA review failed', async () => {
      const { gates, db } = setup();
      db.review.findFirst.mockImplementation(async ({ where }) =>
        where.reviewType === 'QA' ? { status: 'FAILED' } : { status: 'PASSED' },
      );
      expect(await codeOf(gates.assertCanComplete(db as never, waiting))).toBe(
        'qa_required',
      );
    });

    it('answers review_required when no technical review passed', async () => {
      const { gates, db } = setup();
      db.review.findFirst.mockImplementation(async ({ where }) =>
        where.reviewType === 'QA' ? { status: 'PASSED' } : null,
      );
      expect(await codeOf(gates.assertCanComplete(db as never, waiting))).toBe(
        'review_required',
      );
    });

    it('lets a type without approval complete outside the approval status', async () => {
      const { gates, db } = setup();
      db.gateRule.findUnique.mockResolvedValue({
        requiresQa: false,
        requiresReview: true,
        requiresApproval: false,
        approverUserId: null,
        approverRole: null,
      });
      await expect(
        gates.assertCanComplete(db as never, { ...task, status: { isApproval: false } }),
      ).resolves.toBeUndefined();
      expect(db.taskApprovalRequest.findFirst).not.toHaveBeenCalled();
    });
  });

  describe('skipped gates (PR 7.4)', () => {
    const at = (iso: string) => new Date(iso);

    it('counts a QA skip made after the latest QA review', async () => {
      const { gates, db } = setup();
      db.review.findFirst.mockResolvedValue({
        status: 'FAILED',
        createdAt: at('2026-12-18T08:00:00Z'),
      });
      db.activityEvent.findFirst.mockResolvedValue({
        createdAt: at('2026-12-18T09:00:00Z'),
      });

      expect(await gates.latestPassed(db as never, 't1', true)).toBe(true);
      expect(db.activityEvent.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            entityType: 'task',
            entityId: 't1',
            eventType: 'task.gate_skipped',
            metadata: { path: ['gate'], equals: 'QA' },
          },
        }),
      );
    });

    it('counts a skip when no review was ever asked for', async () => {
      const { gates, db } = setup();
      db.review.findFirst.mockResolvedValue(null);
      db.activityEvent.findFirst.mockResolvedValue({
        createdAt: at('2026-12-18T09:00:00Z'),
      });

      expect(await gates.latestPassed(db as never, 't1', false)).toBe(true);
      expect(db.activityEvent.findFirst.mock.calls[0][0].where.metadata.equals).toBe(
        'REVIEW',
      );
    });

    it('lets a newer failed review outweigh an older skip', async () => {
      const { gates, db } = setup();
      db.review.findFirst.mockResolvedValue({
        status: 'FAILED',
        createdAt: at('2026-12-18T10:00:00Z'),
      });
      db.activityEvent.findFirst.mockResolvedValue({
        createdAt: at('2026-12-18T09:00:00Z'),
      });

      expect(await gates.latestPassed(db as never, 't1', true)).toBe(false);
    });

    it('completes outside the approval status when approval was skipped after the latest request', async () => {
      const { gates, db } = setup();
      db.taskApprovalRequest.findFirst.mockResolvedValue({
        status: 'CANCELLED',
        createdAt: at('2026-12-18T08:00:00Z'),
      });
      db.activityEvent.findFirst.mockImplementation(async ({ where }) =>
        where.metadata.equals === 'APPROVAL'
          ? { createdAt: at('2026-12-18T09:00:00Z') }
          : null,
      );

      await expect(
        gates.assertCanComplete(db as never, { ...task, status: { isApproval: false } }),
      ).resolves.toBeUndefined();
    });

    it('does not let an approval skip older than the latest request waive the gate', async () => {
      const { gates, db } = setup();
      db.taskApprovalRequest.findFirst.mockResolvedValue({
        status: 'REJECTED',
        createdAt: at('2026-12-18T10:00:00Z'),
      });
      db.activityEvent.findFirst.mockImplementation(async ({ where }) =>
        where.metadata.equals === 'APPROVAL'
          ? { createdAt: at('2026-12-18T09:00:00Z') }
          : null,
      );

      expect(await codeOf(gates.assertCanComplete(db as never, waiting))).toBe(
        'approval_required',
      );
    });
  });

  describe('assertReadyForApproval', () => {
    it('refuses with qa_required when QA is required and missing', async () => {
      const { gates, db } = setup();
      db.review.findFirst.mockImplementation(async ({ where }) =>
        where.reviewType === 'QA' ? null : { status: 'PASSED' },
      );
      expect(await codeOf(gates.assertReadyForApproval(db as never, task))).toBe(
        'qa_required',
      );
    });

    it('lets a plain task through without QA', async () => {
      const { gates, db } = setup();
      db.taskType.findUnique.mockResolvedValue({ code: 'task' });
      db.review.findFirst.mockImplementation(async ({ where }) =>
        where.reviewType === 'QA' ? null : { status: 'PASSED' },
      );
      await expect(
        gates.assertReadyForApproval(db as never, task),
      ).resolves.toBeUndefined();
    });
  });
});
