import type { AuditLog } from './audit-log.port';
import type { BedAssignmentStore } from './bed-assignment.store.port';
import type { PatientEpisodeRepository } from './patient-episode.repository.port';
import type { ProcessedEventStore } from './processed-event-store.port';
import type { SaturationAlertStore } from './saturation-alert.store.port';
import type { WaitingEpisodesReader } from './waiting-episodes.reader.port';

/** Repositorios que participan de una misma transacción. */
export interface TransactionalPorts {
  readonly processedEvents: ProcessedEventStore;
  readonly episodes: PatientEpisodeRepository;
  readonly audit: AuditLog;
  /** Pacientes en espera vistos por la transacción (VF-008: reglas operacionales por evento). */
  readonly waitingEpisodes: WaitingEpisodesReader;
  readonly saturationAlerts: SaturationAlertStore;
  /** Estado de asignación de box (VF-021, R6), ortogonal al episodio clínico. */
  readonly bedAssignments: BedAssignmentStore;
}

/**
 * Límite transaccional del procesamiento de un evento (VF-003/VF-011): registro de idempotencia,
 * estado del episodio y auditoría se confirman juntos o no se confirman.
 * Nunca debe envolver llamadas HTTP al sistema de camas.
 *
 * El trabajo puede ejecutarse más de una vez (`RetryingUnitOfWork`, VF-011): solo debe producir
 * efectos a través de los puertos recibidos y volver a leer el estado en cada ejecución.
 */
export interface UnitOfWork {
  run<T>(work: (ports: TransactionalPorts) => Promise<T>): Promise<T>;
}
