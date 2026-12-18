import type { PatientId } from '../value-objects/identifiers';

/**
 * Estado de la integración con el sistema de camas, separado del estado clínico del episodio:
 * asignar un box **no** equivale a iniciar la atención (eso lo informa el evento `inicio_atencion`).
 * La máquina completa de reintentos y reconciliación pertenece a VF-010.
 */
export const BedAssignmentStatus = {
  NOT_REQUESTED: 'NOT_REQUESTED',
  /** Solicitud en curso (incluye reintentos). */
  IN_PROGRESS: 'IN_PROGRESS',
  /** El sistema de camas confirmó un box. */
  ASSIGNED: 'ASSIGNED',
  /** Se agotaron los intentos: el paciente sigue en la cola, pendiente de box (R6). */
  PENDING_BOX: 'PENDING_BOX',
} as const;

export type BedAssignmentStatus = (typeof BedAssignmentStatus)[keyof typeof BedAssignmentStatus];

const KEY_PREFIX = 'asignacion-';

/**
 * Clave de idempotencia de `POST /asignar`. El contrato oficial pide "una clave por paciente" y
 * reutilizarla en cada reintento. Se deriva de forma determinista del `paciente_id`, de modo que
 * la misma clave sobrevive a reintentos, timeouts con respuesta perdida y reinicios del servicio,
 * sin depender de estado en memoria.
 */
export function bedAssignmentKeyFor(patient: PatientId): string {
  return `${KEY_PREFIX}${patient}`;
}
