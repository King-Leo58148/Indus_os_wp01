import { Global, Module } from '@nestjs/common';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { AuditController } from './audit.controller';
import { AuditService } from './audit.service';

@Global()
@Module({
  controllers: [AuditController],
  providers: [
    AuditService,
    { provide: CONTRACTS_TOKENS.AUDIT_WRITER, useExisting: AuditService },
  ],
  exports: [CONTRACTS_TOKENS.AUDIT_WRITER, AuditService],
})
export class AuditModule {}
