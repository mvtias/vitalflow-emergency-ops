/** Etiquetas canónicas de categorización ESI/C1–C5. */
export type CategoryLabel = 'C1' | 'C2' | 'C3' | 'C4' | 'C5';

/** Contadores agregados por categoría clínica (`C1`..`C5`), sin identificadores personales. */
export type CategoryCounts = Readonly<Record<CategoryLabel, number>>;

export interface QueueDepthMetric {
  readonly kind: 'QUEUE_DEPTH';
  readonly evaluatedAt: string;
  readonly totalWaiting: number;
  readonly byCategory: CategoryCounts;
  readonly escalatedCount: number;
  readonly slaBreachCount: number;
  readonly slaBreachByCategory: CategoryCounts;
  readonly maxWaitingMinutes: number;
  readonly maxBreachMinutes: number;
}

export interface SaturationAlertMetric {
  readonly kind: 'SATURATION_ALERT_EMITTED';
  readonly at: string;
  readonly waitingC3Count: number;
}

export interface EscalationsAppliedMetric {
  readonly kind: 'ESCALATIONS_APPLIED';
  readonly at: string;
  readonly count: number;
}

export type EventProcessedMetricOutcome =
  'ACCEPTED' | 'DUPLICATE' | 'CONFLICT' | 'REJECTED_STATE' | 'REJECTED_STRUCTURAL';

export interface EventProcessedMetric {
  readonly kind: 'EVENT_PROCESSED';
  readonly outcome: EventProcessedMetricOutcome;
}

export type BedConnectorAttemptOutcome =
  'ASSIGNED' | 'UNAVAILABLE_503' | 'TIMEOUT' | 'TRANSPORT_ERROR';

export interface BedConnectorAttemptMetric {
  readonly kind: 'BED_CONNECTOR_ATTEMPT';
  readonly outcome: BedConnectorAttemptOutcome;
  readonly httpStatus: number | null;
  readonly durationMs: number;
}

export interface BedConnectorResultMetric {
  readonly kind: 'BED_CONNECTOR_RESULT';
  readonly outcome: 'ASSIGNED' | 'PENDING_BOX';
  readonly attempts: number;
}

/**
 * Eventos de métricas operacionales estructuradas y libres de PII (VF-014).
 *
 * Nunca transportan `paciente_id`, `event_id`, `box`, claves de idempotencia ni payloads crudos.
 */
export type OperationalMetricEvent =
  | QueueDepthMetric
  | SaturationAlertMetric
  | EscalationsAppliedMetric
  | EventProcessedMetric
  | BedConnectorAttemptMetric
  | BedConnectorResultMetric;

/** Puerto de salida para emisión de métricas operacionales estructuradas (VF-014). */
export interface OperationalMetricsSink {
  emit(event: OperationalMetricEvent): void;
}

export const NOOP_METRICS_SINK: OperationalMetricsSink = {
  emit(): void {
    // Intencionalmente sin efecto.
  },
};

/** Emite sin permitir que un fallo del destino de telemetría interrumpa el flujo clínico. */
export function emitMetricSafely(
  sink: OperationalMetricsSink,
  event: OperationalMetricEvent,
): void {
  try {
    sink.emit(event);
  } catch {
    // La observabilidad nunca debe abortar un caso de uso de negocio.
  }
}
