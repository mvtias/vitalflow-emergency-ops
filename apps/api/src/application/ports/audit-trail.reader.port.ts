import type { EventId, PatientId } from '../../domain/value-objects/identifiers';
import type { AuditEntry, AuditEntryKind } from './audit-log.port';

/** Entrada de la bitácora con su posición de registro (orden real en que se decidió). */
export interface RecordedAuditEntry extends AuditEntry {
  /** Secuencia creciente asignada al registrar: ordena las decisiones. */
  readonly sequence: number;
}

/** Filtro de consulta. Los criterios presentes se combinan con «y». */
export interface AuditTrailFilter {
  readonly patientId?: PatientId;
  readonly eventId?: EventId;
  readonly kinds?: readonly AuditEntryKind[];
}

/**
 * Lectura de la bitácora de decisiones (VF-012), fuera de las transacciones de escritura: ve lo
 * confirmado. Siempre en orden de registro (`sequence`), no por `at`: `at` es la hora clínica de
 * la decisión para escalamientos y alertas, pero la hora del reloj para la recepción de eventos.
 */
export interface AuditTrailReader {
  find(filter: AuditTrailFilter, limit?: number): Promise<readonly RecordedAuditEntry[]>;
}
