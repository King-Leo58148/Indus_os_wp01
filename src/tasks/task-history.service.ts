import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { AuthenticatedUser } from '../rbac/auth-user.interface';
import { ListTaskHistoryQueryDto, TaskHistoryPageDto } from './dto/task-history.dto';
import { toActivity } from './task.mapper';

const DEFAULT_LIMIT = 50;

// activity_events.id is a number, so the cursor holds a number, not the UUID
// that cursor.ts expects. Wrapped so clients treat it as opaque.
const encodeEventCursor = (id: bigint) =>
  Buffer.from(JSON.stringify({ v: 1, e: id.toString() })).toString('base64url');

function decodeEventCursor(cursor: string): bigint {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      parsed?.v === 1 &&
      typeof parsed.e === 'string' &&
      /^[1-9]\d{0,17}$/.test(parsed.e)
    ) {
      return BigInt(parsed.e);
    }
  } catch {
    // Falls through to the error below.
  }
  throw new BadRequestException('Invalid cursor');
}

/**
 * Full task history (4.3, GET /tasks/{id}/history): every activity event of the
 * task, newest first. Task, review, approval and assignment events are all
 * stored with entity type 'task', so one query covers them. Read only.
 */
@Injectable()
export class TaskHistoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
  ) {}

  async list(
    user: AuthenticatedUser,
    taskId: string,
    query: ListTaskHistoryQueryDto,
  ): Promise<TaskHistoryPageDto> {
    const limit = query.limit ?? DEFAULT_LIMIT;
    const before = query.cursor ? decodeEventCursor(query.cursor) : undefined;
    const task = await this.prisma.task.findFirst({
      where: { id: taskId, deletedAt: null },
      select: { projectId: true },
    });
    if (!task) {
      throw new NotFoundException('Task not found');
    }
    await this.access.assertCan(user, task.projectId, 'activity.read.task');
    // The cursor is only a position: events are read strictly older than it, so
    // it cannot be used to reach another task's events.
    const rows = await this.prisma.activityEvent.findMany({
      where: {
        entityType: 'task',
        entityId: taskId,
        ...(before !== undefined ? { id: { lt: before } } : {}),
      },
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    return {
      data: page.map(toActivity),
      next_cursor:
        rows.length > limit ? encodeEventCursor(page[page.length - 1].id) : null,
    };
  }
}
