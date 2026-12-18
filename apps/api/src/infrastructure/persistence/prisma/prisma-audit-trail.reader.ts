import type { AuditEntry as AuditEntryRow, Prisma } from '@prisma/client';
import { AUDIT_ENTRY_KINDS, type AuditEntryKind } from '../../../application/ports/audit-log.port';
import type {
  AuditTrailFilter,
  AuditTrailReader,
  RecordedAuditEntry,
} from '../../../application/ports/audit-trail.reader.port';
import { DomainError } from '../../../domain/errors';
import { eventId, patientId } from '../../../domain/value-objects/identifiers';
import { PersistedRecordError, dateToClinicalTime } from './clinical-time.mapping';

export class PersistedAuditEntryError extends PersistedRecordError {
  constructor(sequence: bigint, message: string) {
    super(`Entrada de auditoría persistida inválida (#${sequence.toString()}): ${message}`);
  }
}

const KINDS: ReadonlySet<string> = new Set(AUDIT_ENTRY_KINDS);

/**
 * Lectura PostgreSQL de la bitácora de decisiones (VF-012). Orden de registro (`sequence`),
 * apoyado en los índices `(patient_id, sequence)` y `(kind, sequence)`. Cada fila se valida al
 * leerla: una fila fuera del contrato `AuditEntry` es un error de infraestructura, no se adapta.
 */
export class PrismaAuditTrailReader implements AuditTrailReader {
  constructor(private readonly db: Prisma.TransactionClient) {}

  async find(filter: AuditTrailFilter, limit?: number): Promise<readonly RecordedAuditEntry[]> {
    const rows = await this.db.auditEntry.findMany({
      where: {
        ...(filter.patientId === undefined ? {} : { patientId: filter.patientId }),
        ...(filter.eventId === undefined ? {} : { eventId: filter.eventId }),
        ...(filter.kinds === undefined ? {} : { kind: { in: [...filter.kinds] } }),
      },
      orderBy: { sequence: 'asc' },
      ...(limit === undefined ? {} : { take: limit }),
    });
    return rows.map(fromAuditEntryRow);
  }
}

export function fromAuditEntryRow(row: AuditEntryRow): RecordedAuditEntry {
  if (!KINDS.has(row.kind)) {
    throw new PersistedAuditEntryError(row.sequence, `tipo desconocido "${row.kind}".`);
  }
  const details = row.details;
  if (typeof details !== 'object' || details === null || Array.isArray(details)) {
    throw new PersistedAuditEntryError(row.sequence, 'details debe ser un objeto.');
  }
  const flat: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(details)) {
    if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) {
      throw new PersistedAuditEntryError(row.sequence, `details.${key} no es un valor simple.`);
    }
    flat[key] = value as string | number | boolean | null;
  }
  try {
    return {
      sequence: Number(row.sequence),
      kind: row.kind as AuditEntryKind,
      at: dateToClinicalTime(row.at),
      patientId: row.patientId === null ? null : patientId(row.patientId),
      eventId: row.eventId === null ? null : eventId(row.eventId),
      reason: row.reason,
      details: flat,
    };
  } catch (error) {
    if (error instanceof DomainError || error instanceof PersistedRecordError) {
      throw new PersistedAuditEntryError(row.sequence, error.message);
    }
    throw error;
  }
}
