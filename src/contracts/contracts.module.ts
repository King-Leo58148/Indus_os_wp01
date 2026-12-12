import { Global, Module } from '@nestjs/common';
import { CONTRACTS_TOKENS } from './tokens';
import { StubEmployeeDirectoryService } from './stubs/stub-employee-directory.service';
import { ConsoleEmailSenderService } from './stubs/console-email-sender.service';
import { StubSearchableSourceService } from './stubs/stub-searchable-source.service';
import { StubTaskLinkService } from './stubs/stub-task-link.service';

@Global()
@Module({
  providers: [
    {
      provide: CONTRACTS_TOKENS.EMPLOYEE_DIRECTORY_PORT,
      useClass: StubEmployeeDirectoryService,
    },
    {
      provide: CONTRACTS_TOKENS.EMAIL_SENDER,
      useClass: ConsoleEmailSenderService,
    },
    {
      provide: CONTRACTS_TOKENS.SEARCHABLE_SOURCE_PORT,
      useClass: StubSearchableSourceService,
    },
    {
      provide: CONTRACTS_TOKENS.TASK_LINK_PORT,
      useClass: StubTaskLinkService,
    },
  ],
  exports: [
    CONTRACTS_TOKENS.EMPLOYEE_DIRECTORY_PORT,
    CONTRACTS_TOKENS.EMAIL_SENDER,
    CONTRACTS_TOKENS.SEARCHABLE_SOURCE_PORT,
    CONTRACTS_TOKENS.TASK_LINK_PORT,
  ],
})
export class ContractsModule {}
