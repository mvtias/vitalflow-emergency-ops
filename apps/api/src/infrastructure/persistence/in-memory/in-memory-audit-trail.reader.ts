import type {
  AuditTrailFilter,
  AuditTrailReader,
  RecordedAuditEntry,
} from '../../../application/ports/audit-trail.reader.port';
import type { InMemoryUnitOfWork } from './in-memory-unit-of-work';

/** Lectura en memoria de la bitácora confirmada de `InMemoryUnitOfWork` (pruebas). */
export class InMemoryAuditTrailReader implements AuditTrailReader {
  constructor(private readonly uow: InMemoryUnitOfWork) {}

  find(filter: AuditTrailFilter, limit?: number): Promise<readonly RecordedAuditEntry[]> {
    const matching = this.uow.state.audit
      .map((entry, index): RecordedAuditEntry => ({ ...entry, sequence: index + 1 }))
      .filter(
        (entry) =>
          (filter.patientId === undefined || entry.patientId === filter.patientId) &&
          (filter.eventId === undefined || entry.eventId === filter.eventId) &&
          (filter.kinds === undefined || filter.kinds.includes(entry.kind)),
      );
    return Promise.resolve(limit === undefined ? matching : matching.slice(0, limit));
  }
}
