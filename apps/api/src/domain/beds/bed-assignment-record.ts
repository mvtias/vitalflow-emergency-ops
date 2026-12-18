import { DomainError } from '../errors';
import type { ClinicalTime } from '../value-objects/clinical-time';
import type { BoxId, PatientId } from '../value-objects/identifiers';
import { BedAssignmentStatus, bedAssignmentKeyFor } from './bed-assignment';

/** Causa de la última falla de un intento contra el sistema de camas. */
export type BedAssignmentFailure = 'UNAVAILABLE' | 'TIMEOUT' | 'TRANSPORT_ERROR';

/** Cómo se llegó a un estado de asignación registrado. */
export type BedAssignmentSource = 'CONNECTOR' | 'RECONCILIATION';

interface RecordBase {
  readonly patientId: PatientId;
  readonly idempotencyKey: string;
  /** Intentos de la última ejecución del conector que cambió el registro. */
  readonly attempts: number;
  readonly source: BedAssignmentSource;
  readonly updatedAt: ClinicalTime;
}

/**
 * Estado persistido de la integración con el sistema de camas para un paciente (VF-021, R6).
 *
 * Es ortogonal al episodio clínico: no cambia `EpisodeStatus` ni el box clínico (`inicio_atencion`).
 * Un paciente `PENDING_BOX` sigue en la cola de espera.
 */
export type RecordedBedAssignment =
  | (RecordBase & {
      readonly status: typeof BedAssignmentStatus.ASSIGNED;
      readonly box: BoxId;
      readonly lastFailure: null;
    })
  | (RecordBase & {
      readonly status: typeof BedAssignmentStatus.PENDING_BOX;
      readonly box: null;
      readonly lastFailure: BedAssignmentFailure;
    });

/** Resultado de una ejecución del conector, ya resuelto (después de reintentos). */
export type ConnectorOutcome =
  | { readonly kind: 'ASSIGNED'; readonly box: BoxId; readonly attempts: number }
  | {
      readonly kind: 'PENDING_BOX';
      readonly lastFailure: BedAssignmentFailure;
      readonly attempts: number;
    };

/** Qué hacer con el registro tras una ejecución del conector. */
export interface ConnectorOutcomeDecision {
  readonly record: RecordedBedAssignment;
  /** `false` si el registro vigente se conserva tal cual. */
  readonly changed: boolean;
  /** Hubo una asignación previa que esta ejecución fallida no deshace. */
  readonly keptAssignment: boolean;
}

export class InvalidBedAssignmentRecordError extends DomainError {
  readonly code = 'INVALID_BED_ASSIGNMENT_RECORD';

  constructor(message: string) {
    super(message);
  }
}

/**
 * Aplica el resultado de una ejecución del conector al registro vigente (VF-021, Q37).
 *
 * - `ASSIGNED` registra el box confirmado (la misma clave garantiza el mismo box remoto).
 * - `PENDING_BOX` registra la falla y deja al paciente pendiente de box.
 * - Una falla posterior **no** deshace una asignación ya confirmada: el sistema de camas conserva
 *   el box bajo la misma clave, así que el registro sigue `ASSIGNED` (la falla igual se audita).
 */
export function applyConnectorOutcome(
  previous: RecordedBedAssignment | null,
  patient: PatientId,
  outcome: ConnectorOutcome,
  at: ClinicalTime,
): ConnectorOutcomeDecision {
  assertSamePatient(previous, patient);
  assertAttempts(outcome.attempts);
  const base = {
    patientId: patient,
    idempotencyKey: bedAssignmentKeyFor(patient),
    attempts: outcome.attempts,
    source: 'CONNECTOR' as const,
    updatedAt: at,
  };
  if (outcome.kind === 'ASSIGNED') {
    return {
      record: {
        ...base,
        status: BedAssignmentStatus.ASSIGNED,
        box: outcome.box,
        lastFailure: null,
      },
      changed: true,
      keptAssignment: false,
    };
  }
  if (previous?.status === BedAssignmentStatus.ASSIGNED) {
    return { record: previous, changed: false, keptAssignment: true };
  }
  return {
    record: {
      ...base,
      status: BedAssignmentStatus.PENDING_BOX,
      box: null,
      lastFailure: outcome.lastFailure,
    },
    changed: true,
    keptAssignment: false,
  };
}

/**
 * Reconciliación con `GET /estado` (Q34): un paciente pendiente de box al que el sistema de camas
 * ya asignó un box (p. ej. tras un timeout con respuesta perdida) pasa a `ASSIGNED`.
 */
export function reconcilePendingAssignment(
  pending: RecordedBedAssignment,
  remoteBox: BoxId,
  at: ClinicalTime,
): RecordedBedAssignment {
  if (pending.status !== BedAssignmentStatus.PENDING_BOX) {
    throw new InvalidBedAssignmentRecordError(
      `Solo se reconcilia un registro pendiente de box; ${pending.patientId} está ${pending.status}.`,
    );
  }
  return {
    patientId: pending.patientId,
    idempotencyKey: pending.idempotencyKey,
    attempts: pending.attempts,
    source: 'RECONCILIATION',
    updatedAt: at,
    status: BedAssignmentStatus.ASSIGNED,
    box: remoteBox,
    lastFailure: null,
  };
}

function assertSamePatient(previous: RecordedBedAssignment | null, patient: PatientId): void {
  if (previous !== null && previous.patientId !== patient) {
    throw new InvalidBedAssignmentRecordError(
      `El registro de ${previous.patientId} no corresponde a ${patient}.`,
    );
  }
}

function assertAttempts(attempts: number): void {
  if (!Number.isInteger(attempts) || attempts < 1) {
    throw new InvalidBedAssignmentRecordError(
      `Una ejecución del conector tiene al menos un intento; se recibió ${String(attempts)}.`,
    );
  }
}
