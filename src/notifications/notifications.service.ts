import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { NotificationCategory, Prisma } from '@prisma/client';
import {
  DomainEvent,
  IAuditWriter,
  IEmailSender,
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

interface NotificationPreferences {
  mutedCategories?: NotificationCategory[];
  emailOptOutCategories?: NotificationCategory[];
}

@Injectable()
export class NotificationsService implements INotificationPublisher {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONTRACTS_TOKENS.AUDIT_WRITER)
    private readonly auditWriter: IAuditWriter,
    @Inject(CONTRACTS_TOKENS.EMAIL_SENDER)
    private readonly emailSender: IEmailSender,
  ) {}

  async publish(input: NotificationInput): Promise<void> {
    const recipient = await this.prisma.user.findUnique({ where: { id: input.recipientUserId } });
    const prefs = this.preferencesOf(recipient);
    if (this.isMuted(prefs, input.category)) {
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

    await this.routeEmail(recipient, prefs, input.category, input.title, input.message);
  }

  async publishFromEvent(
    event: DomainEvent,
    mapping: {
      category: NotificationCategory;
      title: string;
      message: string;
      recipientUserId?: string | null;
      referenceEntity?: string;
      referenceId?: string;
    },
  ): Promise<void> {
    // A named recipient who is also the actor did this to themselves
    // (self-assign, self-cancel): nothing to tell them.
    if (mapping.recipientUserId === null) return;
    if (mapping.recipientUserId !== undefined && mapping.recipientUserId === event.actorId) {
      return;
    }
    const recipientUserId = mapping.recipientUserId ?? event.actorId;
    const recipient = await this.prisma.user.findUnique({ where: { id: recipientUserId } });
    const prefs = this.preferencesOf(recipient);
    if (this.isMuted(prefs, mapping.category)) {
      return;
    }

    try {
      await this.prisma.notification.create({
        data: {
          recipientUserId,
          category: mapping.category,
          title: mapping.title,
          message: mapping.message,
          referenceEntity: mapping.referenceEntity ?? event.eventName,
          referenceId: mapping.referenceId ?? event.recordId,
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

    await this.routeEmail(recipient, prefs, mapping.category, mapping.title, mapping.message);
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

  private preferencesOf(user: { notificationPreferences: Prisma.JsonValue } | null): NotificationPreferences {
    return (user?.notificationPreferences ?? {}) as NotificationPreferences;
  }

  private isMuted(prefs: NotificationPreferences, category: NotificationCategory): boolean {
    return (prefs.mutedCategories ?? []).includes(category);
  }

  // Email is a second, independent channel (FR-10.1): a category can reach the
  // in-app feed and still be opted out of email on its own.
  private async routeEmail(
    user: { email: string } | null,
    prefs: NotificationPreferences,
    category: NotificationCategory,
    title: string,
    message: string,
  ): Promise<void> {
    if (!user?.email || (prefs.emailOptOutCategories ?? []).includes(category)) {
      return;
    }
    try {
      await this.emailSender.send({ to: user.email, subject: title, textBody: message });
    } catch (err) {
      this.logger.error(
        `Email routing failed for ${category} to ${user.email}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }
}
