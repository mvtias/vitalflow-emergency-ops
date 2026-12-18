import type { BoxId, PatientId } from '../../domain/value-objects/identifiers';

/**
 * Resultado de **un** intento contra `POST /asignar`. La política de timeout (3 s) y
 * reintentos (hasta 2) vive en el conector de VF-010, que compone intentos de este puerto.
 * `TIMEOUT` no implica que el sistema remoto no haya asignado: por eso la clave se reutiliza.
 */
export type BedAssignmentAttempt =
  | { readonly kind: 'ASSIGNED'; readonly box: BoxId }
  | { readonly kind: 'UNAVAILABLE'; readonly httpStatus: number }
  | { readonly kind: 'TIMEOUT' }
  | { readonly kind: 'TRANSPORT_ERROR'; readonly message: string };

export interface RemoteBedAssignment {
  readonly patientId: PatientId;
  readonly box: BoxId;
}

export interface BedAssignmentGateway {
  requestAssignment(
    patientId: PatientId,
    idempotencyKey: string,
    timeoutMs: number,
  ): Promise<BedAssignmentAttempt>;
  /** `GET /estado`: asignaciones registradas por el sistema de camas (reconciliación). */
  listAssignments(): Promise<readonly RemoteBedAssignment[]>;
}
