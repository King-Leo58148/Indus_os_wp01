import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { NotificationCategory, Prisma } from '@prisma/client';
import {
  DomainEvent,
  IAuditWriter,
  INotificationPublisher,
  NotificationInput,
} from '../contracts/interfaces';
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
    if (await this.isMuted(input.recipientUserId, input.category)) {
      return;
    }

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

  async publishFromEvent(
    event: DomainEvent,
    mapping: { category: NotificationCategory; title: string; message: string },
  ): Promise<void> {
    if (await this.isMuted(event.actorId, mapping.category)) {
      return;
    }

    try {
      await this.prisma.notification.create({
        data: {
          recipientUserId: event.actorId,
          category: mapping.category,
          title: mapping.title,
          message: mapping.message,
          referenceEntity: event.eventName,
          referenceId: event.recordId,
          idempotencyKey: event.idempotencyKey,
        },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return;
      }
      throw err;
    }

    await this.auditWriter.write({
      actorId: event.actorId,
      actionType: 'NOTIFICATION_CREATED',
      affectedEntity: 'notifications',
      affectedRecordId: event.recordId,
      newValue: { category: mapping.category, eventName: event.eventName },
      result: 'SUCCESS',
      correlationId: event.correlationId,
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

  private async isMuted(userId: string, category: NotificationCategory): Promise<boolean> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    const prefs = (user?.notificationPreferences ?? {}) as { mutedCategories?: NotificationCategory[] };
    return (prefs.mutedCategories ?? []).includes(category);
  }
}
