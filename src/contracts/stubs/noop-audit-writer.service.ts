import { Injectable, Logger } from '@nestjs/common';
import { AuditRecordInput, IAuditWriter } from '../interfaces';

/**
 * Phase 1 placeholder audit writer. Replaced by Phase 2's PostgreSQL-backed AuditService.
 */
@Injectable()
export class NoopAuditWriterService implements IAuditWriter {
  private readonly logger = new Logger(NoopAuditWriterService.name);

  async write(input: AuditRecordInput): Promise<void> {
    this.logger.debug(
      `[AUDIT-STUB] ${input.actionType} on ${input.affectedEntity}:${input.affectedRecordId} -> ${input.result}`,
    );
  }
}
