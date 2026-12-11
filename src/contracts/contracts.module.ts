import { Global, Module } from '@nestjs/common';
import { CONTRACTS_TOKENS } from './tokens';
import { StubEmployeeDirectoryService } from './stubs/stub-employee-directory.service';
import { ConsoleEmailSenderService } from './stubs/console-email-sender.service';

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
  ],
  exports: [
    CONTRACTS_TOKENS.EMPLOYEE_DIRECTORY_PORT,
    CONTRACTS_TOKENS.EMAIL_SENDER,
  ],
})
export class ContractsModule {}
