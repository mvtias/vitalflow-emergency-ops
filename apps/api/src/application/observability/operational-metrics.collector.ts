import type {
  EventProcessedMetricOutcome,
  OperationalMetricEvent,
  OperationalMetricsSink,
  QueueDepthMetric,
} from '../ports/operational-metrics.port';

export interface BedConnectorMetricsSnapshot {
  readonly totalAttempts: number;
  readonly assignedAttempts: number;
  readonly unavailable503Attempts: number;
  readonly timeoutAttempts: number;
  readonly transportErrorAttempts: number;
  /** Proporción de respuestas HTTP 503 sobre el total de intentos (`0` si no hay intentos). */
  readonly rate503: number;
  readonly averageAttemptDurationMs: number;
  readonly assignedResults: number;
  readonly pendingBoxResults: number;
}

export interface OperationalMetricsSnapshot {
  readonly latestQueueDepth: QueueDepthMetric | null;
  readonly saturationAlertsTotal: number;
  readonly escalationsAppliedTotal: number;
  readonly eventsByOutcome: Readonly<Record<EventProcessedMetricOutcome, number>>;
  readonly bedConnector: BedConnectorMetricsSnapshot;
}

/**
 * Colector en memoria de métricas operacionales libres de PII (VF-014).
 * Agrega profundidad de cola, brechas de SLA, escalamientos, alertas de saturación y tasa de 503
 * del conector de camas.
 */
export class InMemoryOperationalMetricsCollector implements OperationalMetricsSink {
  private latestQueueDepth: QueueDepthMetric | null = null;
  private saturationAlertsTotal = 0;
  private escalationsAppliedTotal = 0;
  private readonly eventsByOutcome: Record<EventProcessedMetricOutcome, number> = {
    ACCEPTED: 0,
    DUPLICATE: 0,
    CONFLICT: 0,
    REJECTED_STATE: 0,
    REJECTED_STRUCTURAL: 0,
  };
  private totalAttempts = 0;
  private assignedAttempts = 0;
  private unavailable503Attempts = 0;
  private timeoutAttempts = 0;
  private transportErrorAttempts = 0;
  private totalAttemptDurationMs = 0;
  private assignedResults = 0;
  private pendingBoxResults = 0;
  private readonly recorded: OperationalMetricEvent[] = [];

  emit(event: OperationalMetricEvent): void {
    this.recorded.push(event);
    switch (event.kind) {
      case 'QUEUE_DEPTH':
        this.latestQueueDepth = event;
        return;
      case 'SATURATION_ALERT_EMITTED':
        this.saturationAlertsTotal += 1;
        return;
      case 'ESCALATIONS_APPLIED':
        this.escalationsAppliedTotal += event.count;
        return;
      case 'EVENT_PROCESSED':
        this.eventsByOutcome[event.outcome] += 1;
        return;
      case 'BED_CONNECTOR_ATTEMPT':
        this.totalAttempts += 1;
        this.totalAttemptDurationMs += event.durationMs;
        if (event.outcome === 'ASSIGNED') {
          this.assignedAttempts += 1;
        } else if (event.outcome === 'UNAVAILABLE_503') {
          this.unavailable503Attempts += 1;
        } else if (event.outcome === 'TIMEOUT') {
          this.timeoutAttempts += 1;
        } else {
          this.transportErrorAttempts += 1;
        }
        return;
      case 'BED_CONNECTOR_RESULT':
        if (event.outcome === 'ASSIGNED') {
          this.assignedResults += 1;
        } else {
          this.pendingBoxResults += 1;
        }
        return;
    }
  }

  events(): readonly OperationalMetricEvent[] {
    return [...this.recorded];
  }

  snapshot(): OperationalMetricsSnapshot {
    return {
      latestQueueDepth: this.latestQueueDepth,
      saturationAlertsTotal: this.saturationAlertsTotal,
      escalationsAppliedTotal: this.escalationsAppliedTotal,
      eventsByOutcome: { ...this.eventsByOutcome },
      bedConnector: {
        totalAttempts: this.totalAttempts,
        assignedAttempts: this.assignedAttempts,
        unavailable503Attempts: this.unavailable503Attempts,
        timeoutAttempts: this.timeoutAttempts,
        transportErrorAttempts: this.transportErrorAttempts,
        rate503: this.totalAttempts === 0 ? 0 : this.unavailable503Attempts / this.totalAttempts,
        averageAttemptDurationMs:
          this.totalAttempts === 0 ? 0 : this.totalAttemptDurationMs / this.totalAttempts,
        assignedResults: this.assignedResults,
        pendingBoxResults: this.pendingBoxResults,
      },
    };
  }
}
