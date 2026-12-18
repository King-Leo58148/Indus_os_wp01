import {
  BadRequestException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { GateRulesService } from './gate-rules.service';

const types = [
  { id: 'type-bug', code: 'bug', name: 'Bug' },
  { id: 'type-feature', code: 'feature', name: 'Feature' },
  { id: 'type-task', code: 'task', name: 'Task' },
];
const user = { userId: 'manager-1', roles: ['MANAGER'], sessionId: 's' } as never;
const rule = (extra: object = {}) => ({
  taskTypeId: 'type-task',
  requiresQa: true,
  requiresReview: false,
  requiresApproval: false,
  ...extra,
});

function setup() {
  const stored: object[] = [];
  const tx = {
    gateRule: {
      findMany: jest.fn().mockImplementation(async () => stored),
      deleteMany: jest.fn().mockImplementation(async () => void stored.splice(0)),
      createMany: jest
        .fn()
        .mockImplementation(async ({ data }) => void stored.push(...data)),
    },
    taskType: { findMany: jest.fn().mockResolvedValue(types) },
    activityEvent: { create: jest.fn() },
  };
  const prisma = {
    project: { findFirst: jest.fn().mockResolvedValue({ id: 'p1', orgId: 'org-1' }) },
    taskType: {
      findMany: tx.taskType.findMany,
      count: jest
        .fn()
        .mockImplementation(
          async ({ where }) => types.filter((t) => where.id.in.includes(t.id)).length,
        ),
    },
    gateRule: { findMany: tx.gateRule.findMany },
    role: { findFirst: jest.fn().mockResolvedValue({ id: 'r1' }) },
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
  };
  const access = {
    assertCan: jest.fn().mockResolvedValue(undefined),
    assignmentBlock: jest.fn().mockResolvedValue(null),
  };
  const audit = { write: jest.fn() };
  const service = new GateRulesService(prisma as never, access as never, audit);
  return { service, prisma, tx, access, audit, stored };
}

describe('GateRulesService', () => {
  it('lists every type, with defaults where the project has no rule', async () => {
    const { service, access } = setup();

    const { data } = await service.list(user, 'p1');

    expect(access.assertCan).toHaveBeenCalledWith(user, 'p1', 'gate_rule.read');
    expect(data.map((r) => [r.taskTypeCode, r.requiresQa, r.configured])).toEqual([
      ['bug', true, false],
      ['feature', true, false],
      ['task', false, false],
    ]);
  });

  it('replaces the rules in one transaction, records activity and audits', async () => {
    const { service, tx, access, audit } = setup();

    const { data } = await service.replace(user, 'p1', { rules: [rule()] } as never, {
      sourceIp: 'ip',
    });

    expect(access.assertCan).toHaveBeenCalledWith(user, 'p1', 'gate_rule.manage');
    expect(tx.gateRule.deleteMany).toHaveBeenCalledWith({ where: { projectId: 'p1' } });
    expect(tx.gateRule.createMany).toHaveBeenCalledWith({
      data: [
        {
          projectId: 'p1',
          taskTypeId: 'type-task',
          requiresQa: true,
          requiresReview: false,
          requiresApproval: false,
          approverUserId: null,
          approverRole: null,
        },
      ],
    });
    expect(data.find((r) => r.taskTypeCode === 'task')).toMatchObject({
      requiresQa: true,
      requiresApproval: false,
      configured: true,
    });
    expect(tx.activityEvent.create.mock.calls[0][0].data).toMatchObject({
      entityType: 'project',
      eventType: 'project.gate_rules_replaced',
    });
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'GATE_RULES_REPLACED', sourceIp: 'ip' }),
    );
  });

  it('an empty list removes every rule, so the defaults apply again', async () => {
    const { service, tx } = setup();

    await service.replace(user, 'p1', { rules: [] } as never);

    expect(tx.gateRule.deleteMany).toHaveBeenCalled();
    expect(tx.gateRule.createMany).not.toHaveBeenCalled();
  });

  it('refuses without gate_rule.manage and writes nothing', async () => {
    const { service, access, prisma } = setup();
    access.assertCan.mockRejectedValue(new ForbiddenException());

    await expect(
      service.replace(user, 'p1', { rules: [rule()] } as never),
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('answers 404 for a missing project before checking access', async () => {
    const { service, prisma, access } = setup();
    prisma.project.findFirst.mockResolvedValue(null);

    await expect(service.list(user, 'nope')).rejects.toThrow(NotFoundException);
    expect(access.assertCan).not.toHaveBeenCalled();
  });

  it.each([
    ['a duplicate type', [rule(), rule()]],
    ["another organisation's type", [rule({ taskTypeId: 'elsewhere' })]],
    ['both approver fields', [rule({ approverUserId: 'u1', approverRole: 'MANAGER' })]],
  ])('answers 400 for %s', async (_n, rules) => {
    const { service, prisma } = setup();

    await expect(service.replace(user, 'p1', { rules } as never)).rejects.toThrow(
      BadRequestException,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ['NOT_MEMBER', /member/],
    ['VIEWER', /viewer/],
  ])('answers 400 for an approver user who is %s', async (block, message) => {
    const { service, access } = setup();
    access.assignmentBlock.mockResolvedValue(block);

    await expect(
      service.replace(user, 'p1', { rules: [rule({ approverUserId: 'u1' })] } as never),
    ).rejects.toThrow(message);
  });

  it('answers 400 for an unknown approver role', async () => {
    const { service, prisma } = setup();
    prisma.role.findFirst.mockResolvedValue(null);

    await expect(
      service.replace(user, 'p1', { rules: [rule({ approverRole: 'NOPE' })] } as never),
    ).rejects.toThrow(/existing role/);
  });

  it('still succeeds when the audit write fails', async () => {
    const { service, audit } = setup();
    audit.write.mockRejectedValue(new Error('down'));
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation();

    await expect(
      service.replace(user, 'p1', { rules: [] } as never),
    ).resolves.toBeDefined();
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });
});
