import type { RecordedBedAssignment } from '../../domain/beds/bed-assignment-record';
import type { PatientId } from '../../domain/value-objects/identifiers';

/**
 * Registro persistente del estado de asignación de box por paciente (VF-021, R6). Participa de la
 * unidad de trabajo: el estado y su auditoría `BED_ASSIGNMENT_*` se confirman juntos.
 *
 * `save` aplica concurrencia optimista sobre lo leído con `findByPatientId` / `findPending` en la
 * misma transacción: si otra transacción cambió el registro, falla sin sobrescribir.
 */
export interface BedAssignmentStore {
  findByPatientId(patient: PatientId): Promise<RecordedBedAssignment | null>;
  /** Registros pendientes de box, en orden de paciente. */
  findPending(): Promise<readonly RecordedBedAssignment[]>;
  save(record: RecordedBedAssignment): Promise<void>;
}
