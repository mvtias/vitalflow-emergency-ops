import type { DomainErrorCode } from '../../domain/errors';
import type { ClinicalTime } from '../../domain/value-objects/clinical-time';
import type { EventId, PatientId } from '../../domain/value-objects/identifiers';

/**
 * Registro persistente de eventos procesados: base de la idempotencia (VF-004).
 * Se registra todo evento estructuralmente válido, aceptado o rechazado, para que una
 * re-entrega produzca exactamente el mismo resultado también después de un reinicio.
 */
export interface ProcessedEventEntry {
  readonly eventId: EventId;
  readonly patientId: PatientId;
  readonly occurredAt: ClinicalTime;
  /** Forma canónica del evento (`canonicalizeEmergencyEvent`). */
  readonly fingerprint: string;
  readonly outcome: 'ACCEPTED' | 'REJECTED';
  readonly rejectionCode: DomainErrorCode | null;
}

export interface ProcessedEventStore {
  findById(eventId: EventId): Promise<ProcessedEventEntry | null>;
  /**
   * Inserta si el `event_id` no existe. La implementación debe apoyarse en una restricción única
   * de la base de datos (no en memoria) y devolver `ALREADY_EXISTS` ante una carrera concurrente.
   */
  insertIfAbsent(entry: ProcessedEventEntry): Promise<'INSERTED' | 'ALREADY_EXISTS'>;
}
