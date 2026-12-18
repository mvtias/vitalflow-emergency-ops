import type { Prisma } from '@prisma/client';
import type { AuditEntry, AuditLog } from '../../../application/ports/audit-log.port';
import { clinicalTimeToDate } from './clinical-time.mapping';

/**
 * Registro mínimo y persistente de auditoría (VF-005): solo inserta entradas del contrato
 * `AuditEntry`, en la misma transacción que el evento y el episodio. Las consultas las hace
 * `PrismaAuditTrailReader` (VF-012).
 */
export class PrismaAuditLog implements AuditLog {
  constructor(private readonly db: Prisma.TransactionClient) {}

  async append(entry: AuditEntry): Promise<void> {
    await this.db.auditEntry.create({
      data: {
        kind: entry.kind,
        at: clinicalTimeToDate(entry.at),
        patientId: entry.patientId,
        eventId: entry.eventId,
        reason: entry.reason,
        details: { ...entry.details },
      },
    });
  }
}
