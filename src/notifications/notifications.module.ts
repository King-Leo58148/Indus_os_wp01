import { Global, Module } from '@nestjs/common';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

@Global()
@Module({
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    { provide: CONTRACTS_TOKENS.NOTIFICATION_PUBLISHER, useExisting: NotificationsService },
  ],
  exports: [NotificationsService, CONTRACTS_TOKENS.NOTIFICATION_PUBLISHER],
})
export class NotificationsModule {}
