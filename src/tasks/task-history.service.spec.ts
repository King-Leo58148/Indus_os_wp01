import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { TaskHistoryService } from './task-history.service';

const user = { id: 'user-1' } as never;
const event = (id: number) => ({
  id: BigInt(id),
  orgId: 'org-1',
  entityType: 'task',
  entityId: 'task-1',
  actorId: 'user-1',
  eventType: 'task.updated',
  beforeJson: null,
  afterJson: null,
  metadata: null,
  createdAt: new Date('2026-12-19T10:00:00Z'),
});

function setup(events: ReturnType<typeof event>[] = []) {
  const prisma = {
    task: { findFirst: jest.fn().mockResolvedValue({ projectId: 'project-1' }) },
    activityEvent: { findMany: jest.fn().mockResolvedValue(events) },
  };
  const access = { assertCan: jest.fn() };
  return {
    prisma,
    access,
    service: new TaskHistoryService(prisma as never, access as never),
  };
}

describe('TaskHistoryService', () => {
  it('returns the task events newest first, after checking activity.read.task', async () => {
    const { service, prisma, access } = setup([event(3), event(2)]);
    const page = await service.list(user, 'task-1', {});
    expect(access.assertCan).toHaveBeenCalledWith(
      user,
      'project-1',
      'activity.read.task',
    );
    expect(prisma.activityEvent.findMany).toHaveBeenCalledWith({
      where: { entityType: 'task', entityId: 'task-1' },
      orderBy: { id: 'desc' },
      take: 51,
    });
    expect(page.data.map((e) => e.id)).toEqual([3, 2]);
    expect(page.next_cursor).toBeNull();
  });

  it('refuses a caller without the permission and reads no events', async () => {
    const { service, prisma, access } = setup();
    access.assertCan.mockRejectedValue(new ForbiddenException());
    await expect(service.list(user, 'task-1', {})).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(prisma.activityEvent.findMany).not.toHaveBeenCalled();
  });

  it('answers 404 for a missing or deleted task before any permission check', async () => {
    const { service, prisma, access } = setup();
    prisma.task.findFirst.mockResolvedValue(null);
    await expect(service.list(user, 'task-1', {})).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(access.assertCan).not.toHaveBeenCalled();
  });

  it('pages: next_cursor points at the last event, and the next page reads older ones', async () => {
    const { service, prisma } = setup([event(5), event(4), event(3)]);
    const first = await service.list(user, 'task-1', { limit: 2 });
    expect(first.data.map((e) => e.id)).toEqual([5, 4]);
    expect(first.next_cursor).not.toBeNull();

    await service.list(user, 'task-1', { limit: 2, cursor: first.next_cursor! });
    expect(prisma.activityEvent.findMany).toHaveBeenLastCalledWith({
      where: { entityType: 'task', entityId: 'task-1', id: { lt: BigInt(4) } },
      orderBy: { id: 'desc' },
      take: 3,
    });
  });

  it.each(['not-a-cursor', Buffer.from('{"v":1,"e":"abc"}').toString('base64url')])(
    'rejects the invalid cursor %s',
    async (cursor) => {
      const { service } = setup();
      await expect(service.list(user, 'task-1', { cursor })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    },
  );
});
