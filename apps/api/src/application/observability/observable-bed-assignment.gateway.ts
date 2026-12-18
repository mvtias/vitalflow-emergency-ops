import type { PatientId } from '../../domain/value-objects/identifiers';
import type {
  BedAssignmentAttempt,
  BedAssignmentGateway,
  RemoteBedAssignment,
} from '../ports/bed-assignment.gateway.port';
import {
  emitMetricSafely,
  type BedConnectorAttemptMetric,
  type OperationalMetricsSink,
} from '../ports/operational-metrics.port';

export type MonotonicNowMs = () => number;

/**
 * Decorador de observabilidad para `BedAssignmentGateway` (VF-014).
 *
 * Mide la duración y clasifica cada intento HTTP (`ASSIGNED`, `UNAVAILABLE_503`, `TIMEOUT`,
 * `TRANSPORT_ERROR`) emitiendo métricas estructuradas sin PII (sin `paciente_id`, `box` ni `clave`).
 */
export class ObservableBedAssignmentGateway implements BedAssignmentGateway {
  constructor(
    private readonly inner: BedAssignmentGateway,
    private readonly metrics: OperationalMetricsSink,
    private readonly nowMs: MonotonicNowMs = () => Date.now(),
  ) {}

  async requestAssignment(
    patientId: PatientId,
    idempotencyKey: string,
    timeoutMs: number,
  ): Promise<BedAssignmentAttempt> {
    const startedAt = this.nowMs();
    const attempt = await this.inner.requestAssignment(patientId, idempotencyKey, timeoutMs);
    const durationMs = Math.max(0, this.nowMs() - startedAt);
    emitMetricSafely(this.metrics, toAttemptMetric(attempt, durationMs));
    return attempt;
  }

  listAssignments(): Promise<readonly RemoteBedAssignment[]> {
    return this.inner.listAssignments();
  }
}

function toAttemptMetric(
  attempt: BedAssignmentAttempt,
  durationMs: number,
): BedConnectorAttemptMetric {
  switch (attempt.kind) {
    case 'ASSIGNED':
      return {
        kind: 'BED_CONNECTOR_ATTEMPT',
        outcome: 'ASSIGNED',
        httpStatus: 200,
        durationMs,
      };
    case 'UNAVAILABLE':
      return {
        kind: 'BED_CONNECTOR_ATTEMPT',
        outcome: 'UNAVAILABLE_503',
        httpStatus: attempt.httpStatus,
        durationMs,
      };
    case 'TIMEOUT':
      return {
        kind: 'BED_CONNECTOR_ATTEMPT',
        outcome: 'TIMEOUT',
        httpStatus: null,
        durationMs,
      };
    case 'TRANSPORT_ERROR':
      return {
        kind: 'BED_CONNECTOR_ATTEMPT',
        outcome: 'TRANSPORT_ERROR',
        httpStatus: null,
        durationMs,
      };
  }
}
