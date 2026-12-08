import { Global, Module } from '@nestjs/common';
import { CONTRACTS_TOKENS } from './tokens';
import { StubEmployeeDirectoryService } from './stubs/stub-employee-directory.service';
import { ConsoleEmailSenderService } from './stubs/console-email-sender.service';
import { NoopAuditWriterService } from './stubs/noop-audit-writer.service';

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
      provide: CONTRACTS_TOKENS.AUDIT_WRITER,
      useClass: NoopAuditWriterService,
    },
  ],
  exports: [
    CONTRACTS_TOKENS.EMPLOYEE_DIRECTORY_PORT,
    CONTRACTS_TOKENS.EMAIL_SENDER,
    CONTRACTS_TOKENS.AUDIT_WRITER,
  ],
})
export class ContractsModule {}
