import { Global, Module } from '@nestjs/common';
import { CONTRACTS_TOKENS } from '../contracts/tokens';
import { AuditService } from './audit.service';

@Global()
@Module({
  providers: [{ provide: CONTRACTS_TOKENS.AUDIT_WRITER, useClass: AuditService }],
  exports: [CONTRACTS_TOKENS.AUDIT_WRITER],
})
export class AuditModule {}
