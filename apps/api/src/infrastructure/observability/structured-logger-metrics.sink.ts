import type {
  OperationalMetricEvent,
  OperationalMetricsSink,
} from '../../application/ports/operational-metrics.port';

/** Interfaz mínima compatible con Pino / `nestjs-pino` para emitir registros JSON estructurados. */
export interface StructuredMetricLogger {
  info(bindings: Readonly<Record<string, unknown>>, message?: string): void;
}

/**
 * Adaptador de infraestructura que emite métricas operacionales como registros JSON estructurados
 * libres de PII (VF-014). Compatible con Pino sin acoplar la capa de aplicación al framework.
 */
export class StructuredLoggerMetricsSink implements OperationalMetricsSink {
  constructor(private readonly logger: StructuredMetricLogger) {}

  emit(event: OperationalMetricEvent): void {
    const { kind, ...fields } = event;
    this.logger.info(
      {
        event: 'vitalflow.metric',
        metric: kind,
        ...fields,
      },
      `metric:${kind}`,
    );
  }
}

/** Difunde una misma métrica a múltiples destinos aislando fallas por destino. */
export class CompositeMetricsSink implements OperationalMetricsSink {
  constructor(private readonly sinks: readonly OperationalMetricsSink[]) {}

  emit(event: OperationalMetricEvent): void {
    for (const sink of this.sinks) {
      try {
        sink.emit(event);
      } catch {
        // Un destino defectuoso no impide entregar la métrica a los demás.
      }
    }
  }
}
