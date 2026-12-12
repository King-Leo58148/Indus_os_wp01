import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ITaskLinkPort } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateActionItemDto,
  CreateMeetingDto,
  ListMeetingsQueryDto,
  UpdateActionItemDto,
} from './dto/meetings.dto';

@Injectable()
export class MeetingsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONTRACTS_TOKENS.TASK_LINK_PORT)
    private readonly taskLink: ITaskLinkPort,
  ) {}

  async create(userId: string, dto: CreateMeetingDto) {
    return this.prisma.meeting.create({
      data: {
        title: dto.title,
        agenda: dto.agenda,
        notes: dto.notes,
        decisions: dto.decisions,
        scheduledAt: new Date(dto.scheduledAt),
        createdByUserId: userId,
        participants: dto.participantUserIds
          ? { create: dto.participantUserIds.map((participantUserId) => ({ userId: participantUserId })) }
          : undefined,
      },
      include: { participants: true },
    });
  }

  async findAll(query: ListMeetingsQueryDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;

    const [items, total] = await Promise.all([
      this.prisma.meeting.findMany({
        orderBy: { scheduledAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { participants: true, _count: { select: { actionItems: true } } },
      }),
      this.prisma.meeting.count(),
    ]);

    return { items, total, page, pageSize };
  }

  async findById(id: string) {
    const meeting = await this.prisma.meeting.findUnique({
      where: { id },
      include: { participants: true, actionItems: true },
    });
    if (!meeting) {
      throw new NotFoundException('Meeting not found');
    }
    return meeting;
  }

  async addActionItem(meetingId: string, dto: CreateActionItemDto) {
    await this.findById(meetingId);
    if (dto.linkedTaskId && !(await this.taskLink.taskExists(dto.linkedTaskId))) {
      throw new BadRequestException('linkedTaskId does not reference a known task');
    }

    return this.prisma.actionItem.create({
      data: {
        meetingId,
        description: dto.description,
        assigneeUserId: dto.assigneeUserId,
        dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined,
        linkedTaskId: dto.linkedTaskId,
      },
    });
  }

  async updateActionItem(actionItemId: string, dto: UpdateActionItemDto) {
    const existing = await this.prisma.actionItem.findUnique({ where: { id: actionItemId } });
    if (!existing) {
      throw new NotFoundException('Action item not found');
    }
    if (dto.linkedTaskId && !(await this.taskLink.taskExists(dto.linkedTaskId))) {
      throw new BadRequestException('linkedTaskId does not reference a known task');
    }

    return this.prisma.actionItem.update({
      where: { id: actionItemId },
      data: {
        status: dto.status,
        linkedTaskId: dto.linkedTaskId,
      },
    });
  }
}
