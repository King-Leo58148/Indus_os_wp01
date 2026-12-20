import { Logger } from '@nestjs/common';
import { DomainEvent } from '../contracts/interfaces';
import { EVENT_NOTIFICATION_MAP } from '../notifications/notifications-event.subscriber';
import {
  approvalEventKey,
  emitApprovalDecided,
  emitApprovalRequested,
} from './approval-events';

const facts = {
  orgId: 'org-1',
  taskId: 'task-1',
  taskTitle: 'Fix login',
  actorId: 'requester-1',
  approvalId: 'approval-1',
  approverId: 'approver-1',
  requestedBy: 'requester-1',
  dueAt: '2026-12-21T09:00:00.000Z',
};
const logger = new Logger('test');

// Captures what the helpers emit, to feed Developer 1's notice map.
async function emitted(
  send: (bus: { emit: jest.Mock }) => Promise<void>,
): Promise<DomainEvent> {
  const bus = { emit: jest.fn() };
  await send(bus);
  expect(bus.emit).toHaveBeenCalledTimes(1);
  return bus.emit.mock.calls[0][0] as DomainEvent;
}

describe('approval events', () => {
  it('keys each event by its approval', () => {
    expect(approvalEventKey('approval.requested', 'a-1')).toBe('approval.requested:a-1');
    expect(approvalEventKey('approval.decided', 'a-1')).toBe('approval.decided:a-1');
  });

  it('logs a failed emit instead of throwing', async () => {
    const bus = { emit: jest.fn().mockRejectedValue(new Error('down')) };
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    await expect(emitApprovalRequested(bus, logger, facts)).resolves.toBeUndefined();
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  // Contract with Developer 1's subscriber (read only here): the fields we send
  // give the notices the lead asked for.
  describe("Developer 1's notices for what we emit", () => {
    it('approval.requested: tells the approver, with the task title and due date, linked to the approval', async () => {
      const event = await emitted((bus) => emitApprovalRequested(bus, logger, facts));
      const notice = EVENT_NOTIFICATION_MAP['approval.requested'](event);

      expect(notice.recipientUserId).toBe('approver-1');
      expect(notice.category).toBe('APPROVAL_REQUEST');
      expect(notice.message).toContain('"Fix login"');
      expect(notice.message).toContain('2026-12-21 09:00 UTC');
      expect(notice).toMatchObject({
        referenceEntity: 'approvals',
        referenceId: 'approval-1',
      });
    });

    it.each([
      ['APPROVED', 'approved'],
      ['REJECTED', 'rejected'],
      ['CHANGES_REQUESTED', 'changes requested'],
    ] as const)(
      'approval.decided %s: tells the requester the outcome and the task title',
      async (decision, words) => {
        const event = await emitted((bus) =>
          emitApprovalDecided(bus, logger, {
            ...facts,
            actorId: 'approver-1',
            decision,
            decidedBy: 'approver-1',
            override: false,
          }),
        );
        const notice = EVENT_NOTIFICATION_MAP['approval.decided'](event);

        expect(notice.recipientUserId).toBe('requester-1');
        expect(notice.category).toBe('APPROVAL_DECIDED');
        expect(notice.message).toContain('"Fix login"');
        expect(notice.message).toContain(words);
        expect(notice).toMatchObject({
          referenceEntity: 'approvals',
          referenceId: 'approval-1',
        });
      },
    );

    it('falls back safely when the title, deadline or decision is missing', async () => {
      const requested = await emitted((bus) =>
        emitApprovalRequested(bus, logger, { ...facts, taskTitle: '', dueAt: null }),
      );
      const ask = EVENT_NOTIFICATION_MAP['approval.requested'](requested);
      expect(ask.recipientUserId).toBe('approver-1');
      expect(ask.message).toBe('task task-1 needs your approval.');

      const decided = await emitted((bus) =>
        emitApprovalDecided(bus, logger, {
          ...facts,
          decision: 'UNKNOWN' as never,
          decidedBy: 'approver-1',
          override: false,
        }),
      );
      const told = EVENT_NOTIFICATION_MAP['approval.decided'](decided);
      expect(told.recipientUserId).toBe('requester-1');
      expect(told.message).toContain('was decided');
    });
  });
});
