import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditRecordInput, IAuditWriter } from '../contracts/interfaces';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class AuditService implements IAuditWriter {
  constructor(private readonly prisma: PrismaService) {}

  async write(input: AuditRecordInput): Promise<void> {
    try {
      await this.prisma.auditEvent.create({
        data: {
          actorId: input.actorId ?? null,
          actionType: input.actionType,
          affectedEntity: input.affectedEntity,
          affectedRecordId: input.affectedRecordId,
          previousValue:
            input.previousValue === null
              ? Prisma.JsonNull
              : (input.previousValue as Prisma.InputJsonValue | undefined),
          newValue:
            input.newValue === null
              ? Prisma.JsonNull
              : (input.newValue as Prisma.InputJsonValue | undefined),
          sourceIp: input.sourceIp ?? null,
          sessionId: input.sessionId ?? null,
          result: input.result,
          correlationId: input.correlationId,
        },
      });
    } catch (err) {
      // A DB-level unique constraint on (correlationId, actionType) — not a
      // prior findFirst check — is what makes this idempotent under
      // concurrent writes: a race between a findFirst and a create can let
      // two concurrent calls both insert, a constraint violation cannot.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return;
      }
      throw err;
    }
  }
}
