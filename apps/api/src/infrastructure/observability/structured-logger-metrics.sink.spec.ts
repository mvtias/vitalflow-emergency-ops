import { InMemoryOperationalMetricsCollector } from '../../application/observability/operational-metrics.collector';
import {
  CompositeMetricsSink,
  StructuredLoggerMetricsSink,
} from './structured-logger-metrics.sink';

describe('StructuredLoggerMetricsSink / CompositeMetricsSink (VF-014)', () => {
  it('emite registros estructurados compatibles con Pino sin PII', () => {
    const logged: Array<{ bindings: Readonly<Record<string, unknown>>; message?: string }> = [];
    const sink = new StructuredLoggerMetricsSink({
      info(bindings, message) {
        logged.push({ bindings, message });
      },
    });

    sink.emit({
      kind: 'BED_CONNECTOR_ATTEMPT',
      outcome: 'UNAVAILABLE_503',
      httpStatus: 503,
      durationMs: 42,
    });

    expect(logged).toEqual([
      {
        bindings: {
          event: 'vitalflow.metric',
          metric: 'BED_CONNECTOR_ATTEMPT',
          outcome: 'UNAVAILABLE_503',
          httpStatus: 503,
          durationMs: 42,
        },
        message: 'metric:BED_CONNECTOR_ATTEMPT',
      },
    ]);
  });

  it('CompositeMetricsSink difunde a todos los sinks aunque uno lance error', () => {
    const collector = new InMemoryOperationalMetricsCollector();
    const failing = {
      emit(): void {
        throw new Error('fallo de destino');
      },
    };
    const composite = new CompositeMetricsSink([failing, collector]);
    composite.emit({ kind: 'EVENT_PROCESSED', outcome: 'ACCEPTED' });
    expect(collector.snapshot().eventsByOutcome.ACCEPTED).toBe(1);
  });
});
