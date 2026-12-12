import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateCommentDto, CreateDiscussionDto, ListQueryDto } from './dto/discussions.dto';

@Injectable()
export class DiscussionsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(userId: string, dto: CreateDiscussionDto) {
    return this.prisma.discussion.create({
      data: { title: dto.title, createdByUserId: userId },
    });
  }

  async findAll(query: ListQueryDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;

    const [items, total] = await Promise.all([
      this.prisma.discussion.findMany({
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { _count: { select: { comments: true } } },
      }),
      this.prisma.discussion.count(),
    ]);

    return { items, total, page, pageSize };
  }

  async findById(id: string) {
    const discussion = await this.prisma.discussion.findUnique({ where: { id } });
    if (!discussion) {
      throw new NotFoundException('Discussion not found');
    }
    return discussion;
  }

  async addComment(userId: string, discussionId: string, dto: CreateCommentDto) {
    await this.findById(discussionId);
    return this.prisma.comment.create({
      data: { discussionId, authorUserId: userId, body: dto.body },
    });
  }

  async listComments(discussionId: string, query: ListQueryDto) {
    await this.findById(discussionId);
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;

    const [items, total] = await Promise.all([
      this.prisma.comment.findMany({
        where: { discussionId },
        orderBy: { createdAt: 'asc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.comment.count({ where: { discussionId } }),
    ]);

    return { items, total, page, pageSize };
  }
}
