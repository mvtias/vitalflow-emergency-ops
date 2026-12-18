import { InMemoryOperationalMetricsCollector } from './operational-metrics.collector';
import { emitMetricSafely, NOOP_METRICS_SINK } from '../ports/operational-metrics.port';

describe('InMemoryOperationalMetricsCollector (VF-014)', () => {
  it('inicia con tasas y contadores en cero', () => {
    const collector = new InMemoryOperationalMetricsCollector();
    expect(collector.snapshot()).toEqual({
      latestQueueDepth: null,
      saturationAlertsTotal: 0,
      escalationsAppliedTotal: 0,
      eventsByOutcome: {
        ACCEPTED: 0,
        DUPLICATE: 0,
        CONFLICT: 0,
        REJECTED_STATE: 0,
        REJECTED_STRUCTURAL: 0,
      },
      bedConnector: {
        totalAttempts: 0,
        assignedAttempts: 0,
        unavailable503Attempts: 0,
        timeoutAttempts: 0,
        transportErrorAttempts: 0,
        rate503: 0,
        averageAttemptDurationMs: 0,
        assignedResults: 0,
        pendingBoxResults: 0,
      },
    });
    expect(collector.events()).toEqual([]);
  });

  it('agrega cola, saturación, escalamientos, eventos y tasa de 503 del conector', () => {
    const collector = new InMemoryOperationalMetricsCollector();

    collector.emit({
      kind: 'QUEUE_DEPTH',
      evaluatedAt: '2030-01-15T10:00',
      totalWaiting: 4,
      byCategory: { C1: 0, C2: 1, C3: 2, C4: 1, C5: 0 },
      escalatedCount: 1,
      slaBreachCount: 2,
      slaBreachByCategory: { C1: 0, C2: 0, C3: 1, C4: 1, C5: 0 },
      maxWaitingMinutes: 120,
      maxBreachMinutes: 30,
    });
    collector.emit({ kind: 'SATURATION_ALERT_EMITTED', at: '2030-01-15T10:05', waitingC3Count: 5 });
    collector.emit({ kind: 'ESCALATIONS_APPLIED', at: '2030-01-15T10:05', count: 2 });
    collector.emit({ kind: 'EVENT_PROCESSED', outcome: 'ACCEPTED' });
    collector.emit({ kind: 'EVENT_PROCESSED', outcome: 'DUPLICATE' });
    collector.emit({ kind: 'EVENT_PROCESSED', outcome: 'REJECTED_STRUCTURAL' });

    collector.emit({
      kind: 'BED_CONNECTOR_ATTEMPT',
      outcome: 'UNAVAILABLE_503',
      httpStatus: 503,
      durationMs: 100,
    });
    collector.emit({
      kind: 'BED_CONNECTOR_ATTEMPT',
      outcome: 'UNAVAILABLE_503',
      httpStatus: 503,
      durationMs: 200,
    });
    collector.emit({
      kind: 'BED_CONNECTOR_ATTEMPT',
      outcome: 'TIMEOUT',
      httpStatus: null,
      durationMs: 3000,
    });
    collector.emit({
      kind: 'BED_CONNECTOR_ATTEMPT',
      outcome: 'TRANSPORT_ERROR',
      httpStatus: null,
      durationMs: 50,
    });
    collector.emit({
      kind: 'BED_CONNECTOR_ATTEMPT',
      outcome: 'ASSIGNED',
      httpStatus: 200,
      durationMs: 150,
    });
    collector.emit({ kind: 'BED_CONNECTOR_RESULT', outcome: 'ASSIGNED', attempts: 3 });
    collector.emit({ kind: 'BED_CONNECTOR_RESULT', outcome: 'PENDING_BOX', attempts: 1 });

    const snap = collector.snapshot();
    expect(snap.latestQueueDepth?.totalWaiting).toBe(4);
    expect(snap.saturationAlertsTotal).toBe(1);
    expect(snap.escalationsAppliedTotal).toBe(2);
    expect(snap.eventsByOutcome).toEqual({
      ACCEPTED: 1,
      DUPLICATE: 1,
      CONFLICT: 0,
      REJECTED_STATE: 0,
      REJECTED_STRUCTURAL: 1,
    });
    expect(snap.bedConnector).toEqual({
      totalAttempts: 5,
      assignedAttempts: 1,
      unavailable503Attempts: 2,
      timeoutAttempts: 1,
      transportErrorAttempts: 1,
      rate503: 0.4,
      averageAttemptDurationMs: 700,
      assignedResults: 1,
      pendingBoxResults: 1,
    });
    expect(collector.events()).toHaveLength(13);
  });

  it('emitMetricSafely aísla errores del sink y NOOP_METRICS_SINK no falla', () => {
    const failingSink = {
      emit(): void {
        throw new Error('sink caído');
      },
    };
    expect(() =>
      emitMetricSafely(failingSink, { kind: 'EVENT_PROCESSED', outcome: 'ACCEPTED' }),
    ).not.toThrow();
    expect(() =>
      emitMetricSafely(NOOP_METRICS_SINK, { kind: 'EVENT_PROCESSED', outcome: 'ACCEPTED' }),
    ).not.toThrow();
  });
});
