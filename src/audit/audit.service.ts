import { Injectable } from '@nestjs/common';
import { AuditEvent, Prisma } from '@prisma/client';
import { AuditRecordInput, IAuditWriter } from '../contracts/interfaces';
import { PrismaService } from '../prisma/prisma.service';
import { ListAuditQueryDto } from './dto/audit.dto';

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

  async findAll(
    query: ListAuditQueryDto,
  ): Promise<{ items: AuditEvent[]; total: number; page: number; pageSize: number }> {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const where: Prisma.AuditEventWhereInput = {
      ...(query.actorId ? { actorId: query.actorId } : {}),
      ...(query.affectedEntity ? { affectedEntity: query.affectedEntity } : {}),
      ...(query.affectedRecordId ? { affectedRecordId: query.affectedRecordId } : {}),
      ...(query.actionType ? { actionType: query.actionType } : {}),
      ...(query.from || query.to
        ? {
            createdAt: {
              ...(query.from ? { gte: new Date(query.from) } : {}),
              ...(query.to ? { lte: new Date(query.to) } : {}),
            },
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.auditEvent.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.auditEvent.count({ where }),
    ]);

    return { items, total, page, pageSize };
  }
}
