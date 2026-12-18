import { BED_CONNECTOR_POLICY } from '@vitalflow/shared';
import { BedAssignmentStatus, bedAssignmentKeyFor } from '../../domain/beds/bed-assignment';
import type { BoxId, PatientId } from '../../domain/value-objects/identifiers';
import type {
  BedAssignmentAttempt,
  BedAssignmentGateway,
} from '../ports/bed-assignment.gateway.port';
import {
  NOOP_METRICS_SINK,
  emitMetricSafely,
  type OperationalMetricsSink,
} from '../ports/operational-metrics.port';
import type { BedAssignmentRecorder } from './bed-assignment.recorder';

/** Resultado de la política resiliente (timeout 3 s, hasta 2 reintentos). */
export type AssignBedResult =
  | {
      readonly kind: 'ASSIGNED';
      readonly status: typeof BedAssignmentStatus.ASSIGNED;
      readonly box: BoxId;
      readonly attempts: number;
      readonly idempotencyKey: string;
    }
  | {
      readonly kind: 'PENDING_BOX';
      readonly status: typeof BedAssignmentStatus.PENDING_BOX;
      readonly attempts: number;
      readonly idempotencyKey: string;
      readonly lastAttempt: BedAssignmentAttempt;
    };

/**
 * Orquesta la asignación de box con la política oficial del conector (VF-010 / CA6):
 * - misma `clave` determinista en cada intento (`bedAssignmentKeyFor`);
 * - a lo sumo `1 + maxRetries` intentos;
 * - timeout por intento según `BED_CONNECTOR_POLICY.attemptTimeoutMs`;
 * - reintenta ante `UNAVAILABLE` (p. ej. 503) y `TIMEOUT` (respuesta perdida posible);
 * - no reintenta conflictos HTTP / errores de transporte no recuperables;
 * - agotar intentos ⇒ `PENDING_BOX` (R6) sin mutar el estado clínico del episodio;
 * - con `BedAssignmentRecorder`, el resultado y cada intento quedan registrados (VF-021).
 *
 * Un intento HTTP concreto vive en `BedAssignmentGateway` (un intento por llamada).
 */
export class AssignBedUseCase {
  /**
   * @param recorder opcional (VF-021): si está presente, cada ejecución persiste su resultado y la
   *   auditoría `BED_ASSIGNMENT_*` en una transacción posterior a los intentos HTTP. Si ese registro
   *   falla, el error se propaga; repetir la ejecución es seguro (misma clave, mismo box remoto).
   */
  constructor(
    private readonly gateway: BedAssignmentGateway,
    private readonly metrics: OperationalMetricsSink = NOOP_METRICS_SINK,
    private readonly recorder: BedAssignmentRecorder | null = null,
  ) {}

  async execute(patientId: PatientId): Promise<AssignBedResult> {
    const idempotencyKey = bedAssignmentKeyFor(patientId);
    const maxAttempts = 1 + BED_CONNECTOR_POLICY.maxRetries;
    const request = () =>
      this.gateway.requestAssignment(
        patientId,
        idempotencyKey,
        BED_CONNECTOR_POLICY.attemptTimeoutMs,
      );

    let lastAttempt = await request();
    const attempts: BedAssignmentAttempt[] = [lastAttempt];
    while (attempts.length < maxAttempts && isRetryable(lastAttempt)) {
      lastAttempt = await request();
      attempts.push(lastAttempt);
    }

    await this.recorder?.record(patientId, attempts);

    if (lastAttempt.kind === 'ASSIGNED') {
      emitMetricSafely(this.metrics, {
        kind: 'BED_CONNECTOR_RESULT',
        outcome: 'ASSIGNED',
        attempts: attempts.length,
      });
      return {
        kind: 'ASSIGNED',
        status: BedAssignmentStatus.ASSIGNED,
        box: lastAttempt.box,
        attempts: attempts.length,
        idempotencyKey,
      };
    }

    emitMetricSafely(this.metrics, {
      kind: 'BED_CONNECTOR_RESULT',
      outcome: 'PENDING_BOX',
      attempts: attempts.length,
    });
    return {
      kind: 'PENDING_BOX',
      status: BedAssignmentStatus.PENDING_BOX,
      attempts: attempts.length,
      idempotencyKey,
      lastAttempt,
    };
  }
}

function isRetryable(attempt: BedAssignmentAttempt): boolean {
  return attempt.kind === 'UNAVAILABLE' || attempt.kind === 'TIMEOUT';
}
