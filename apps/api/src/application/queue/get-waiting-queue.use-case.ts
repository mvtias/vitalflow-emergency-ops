import type { ExpectedQueueItem } from '@vitalflow/shared';
import {
  buildWaitingQueue,
  type WaitingQueue,
  type WaitingQueueEntry,
} from '../../domain/queue/waiting-queue';
import type { TargetTimePolicy } from '../../domain/policies/target-time-policy';
import type { Clock } from '../ports/clock.port';
import {
  NOOP_METRICS_SINK,
  emitMetricSafely,
  type OperationalMetricsSink,
} from '../ports/operational-metrics.port';
import type { WaitingEpisodesReader } from '../ports/waiting-episodes.reader.port';
import { summarizeQueueMetrics } from '../observability/queue-metrics';

/**
 * Consulta de la cola de espera (VF-006): proyección de solo lectura, sin entidad persistida propia.
 *
 * - Captura **una sola** hora de evaluación (`Clock.now()`) por generación de la cola.
 * - `TargetTimePolicy` se construye desde `tiempos_objetivo.json` validado (sin valores en código).
 * - No decide ni aplica escalamientos: usa la evidencia ya registrada en el episodio (VF-007).
 */
export class GetWaitingQueueUseCase {
  constructor(
    private readonly reader: WaitingEpisodesReader,
    private readonly clock: Clock,
    private readonly targets: TargetTimePolicy,
    private readonly metrics: OperationalMetricsSink = NOOP_METRICS_SINK,
  ) {}

  async execute(): Promise<WaitingQueue> {
    const evaluatedAt = this.clock.now();
    const episodes = await this.reader.findWaiting();
    const queue = buildWaitingQueue(episodes, evaluatedAt, this.targets);
    emitMetricSafely(this.metrics, summarizeQueueMetrics(queue));
    return queue;
  }
}

/** Vista con la forma del contrato oficial de cola (`ejemplos_aceptacion.json`), sin `motivo`. */
export type ExternalQueueItem = Pick<
  ExpectedQueueItem,
  'paciente_id' | 'categoria_efectiva' | 'escalada'
>;

/**
 * Proyección interna → forma oficial. Los campos internos (espera, objetivo, motivos, evidencia)
 * no forman parte del contrato externo.
 */
export function toExternalQueueItem(entry: WaitingQueueEntry): ExternalQueueItem {
  return {
    paciente_id: entry.patientId,
    categoria_efectiva: entry.effectiveCategory.value,
    escalada: entry.escalated,
  };
}
