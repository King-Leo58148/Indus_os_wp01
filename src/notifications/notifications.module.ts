import { Global, Module, OnModuleInit } from '@nestjs/common';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { EventBusService } from '../events/event-bus.service';
import { UsersModule } from '../users/users.module';
import { registerNotificationSubscriptions } from './notifications-event.subscriber';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

@Global()
@Module({
  imports: [UsersModule],
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    { provide: CONTRACTS_TOKENS.NOTIFICATION_PUBLISHER, useExisting: NotificationsService },
  ],
  exports: [NotificationsService, CONTRACTS_TOKENS.NOTIFICATION_PUBLISHER],
})
export class NotificationsModule implements OnModuleInit {
  constructor(
    private readonly eventBus: EventBusService,
    private readonly notificationsService: NotificationsService,
  ) {}

  onModuleInit(): void {
    registerNotificationSubscriptions(this.eventBus, this.notificationsService);
  }
}
