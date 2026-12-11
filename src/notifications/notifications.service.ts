import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { NotificationCategory, Prisma } from '@prisma/client';
import { IAuditWriter, INotificationPublisher, NotificationInput } from '../contracts/interfaces';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { PrismaService } from '../prisma/prisma.service';
import { ListNotificationsQueryDto } from './dto/notifications.dto';

export interface NotificationView {
  id: string;
  category: NotificationCategory;
  title: string;
  message: string;
  referenceEntity: string | null;
  referenceId: string | null;
  isRead: boolean;
  createdAt: Date;
}

@Injectable()
export class NotificationsService implements INotificationPublisher {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
  ) {}

  async publish(input: NotificationInput): Promise<void> {
    await this.prisma.notification.create({
      data: {
        recipientUserId: input.recipientUserId,
        category: input.category,
        title: input.title,
        message: input.message,
        referenceEntity: input.referenceEntity ?? null,
        referenceId: input.referenceId ?? null,
      },
    });
  }

  async findForUser(
    userId: string,
    query: ListNotificationsQueryDto,
  ): Promise<{ items: NotificationView[]; total: number; page: number; pageSize: number }> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const where: Prisma.NotificationWhereInput = {
      recipientUserId: userId,
      ...(query.unreadOnly ? { isRead: false } : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.notification.count({ where }),
    ]);

    return { items, total, page, pageSize };
  }

  async markRead(userId: string, notificationId: string): Promise<void> {
    const { count } = await this.prisma.notification.updateMany({
      where: { id: notificationId, recipientUserId: userId },
      data: { isRead: true, readAt: new Date() },
    });
    if (count === 0) {
      throw new NotFoundException('Notification not found');
    }
  }
}
