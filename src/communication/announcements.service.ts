import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateAnnouncementDto, ListAnnouncementsQueryDto } from './dto/announcements.dto';

@Injectable()
export class AnnouncementsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(authorUserId: string, dto: CreateAnnouncementDto) {
    return this.prisma.announcement.create({
      data: {
        title: dto.title,
        body: dto.body,
        authorUserId,
        targetDivision: dto.targetDivision,
      },
    });
  }

  async findAll(query: ListAnnouncementsQueryDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;

    const [items, total] = await Promise.all([
      this.prisma.announcement.findMany({
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { _count: { select: { acknowledgments: true } } },
      }),
      this.prisma.announcement.count(),
    ]);

    return { items, total, page, pageSize };
  }

  async acknowledge(userId: string, announcementId: string) {
    const announcement = await this.prisma.announcement.findUnique({
      where: { id: announcementId },
    });
    if (!announcement) {
      throw new NotFoundException('Announcement not found');
    }

    try {
      await this.prisma.announcementAcknowledgment.create({
        data: { announcementId, userId },
      });
    } catch (err) {
      // Idempotent: acknowledging twice is a no-op, not an error.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return { acknowledged: true };
      }
      throw err;
    }

    return { acknowledged: true };
  }
}
