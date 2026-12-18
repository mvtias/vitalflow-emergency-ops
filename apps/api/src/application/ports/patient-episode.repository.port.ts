import type { PatientEpisode } from '../../domain/patient/patient-episode';
import type { PatientId } from '../../domain/value-objects/identifiers';

/**
 * Persistencia del agregado `PatientEpisode` (VF-005). Mapea vía `toSnapshot` / `restore`.
 * `save` no debe sobrescribir en silencio una versión más reciente: ante una escritura concurrente
 * incompatible, la implementación lanza un error para que la unidad de trabajo haga rollback.
 * `findByPatientId` debe devolver una instancia nueva en cada llamada: el caso de uso puede
 * mutarla y luego descartarla sin guardar (p. ej. ante una carrera de idempotencia).
 */
export interface PatientEpisodeRepository {
  findByPatientId(patientId: PatientId): Promise<PatientEpisode | null>;
  save(episode: PatientEpisode): Promise<void>;
}
