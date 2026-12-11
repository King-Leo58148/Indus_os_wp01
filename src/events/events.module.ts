import { Global, Module } from '@nestjs/common';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { EventBusService } from './event-bus.service';

@Global()
@Module({
  providers: [
    EventBusService,
    { provide: CONTRACTS_TOKENS.EVENT_BUS, useExisting: EventBusService },
  ],
  exports: [EventBusService, CONTRACTS_TOKENS.EVENT_BUS],
})
export class EventsModule {}
