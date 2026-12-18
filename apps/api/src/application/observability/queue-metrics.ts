import type { WaitingQueue } from '../../domain/queue/waiting-queue';
import type {
  CategoryCounts,
  CategoryLabel,
  QueueDepthMetric,
} from '../ports/operational-metrics.port';

function emptyCategoryCounts(): Record<CategoryLabel, number> {
  return { C1: 0, C2: 0, C3: 0, C4: 0, C5: 0 };
}

/**
 * Resume la proyección de la cola en una métrica operacional estructurada libre de PII (VF-014):
 * - `byCategory`: profundidad por categoría **efectiva** (la que ordena la cola);
 * - `slaBreachByCategory`: incumplimientos de SLA por categoría **original** (regla de SLA).
 */
export function summarizeQueueMetrics(queue: WaitingQueue): QueueDepthMetric {
  const byCategory = emptyCategoryCounts();
  const slaBreachByCategory = emptyCategoryCounts();
  let escalatedCount = 0;
  let slaBreachCount = 0;
  let maxWaitingMinutes = 0;
  let maxBreachMinutes = 0;

  for (const entry of queue.entries) {
    byCategory[entry.effectiveCategory.label] += 1;
    if (entry.escalated) {
      escalatedCount += 1;
    }
    if (entry.waitingMinutes > maxWaitingMinutes) {
      maxWaitingMinutes = entry.waitingMinutes;
    }
    if (entry.targetExceeded) {
      slaBreachCount += 1;
      slaBreachByCategory[entry.originalCategory.label] += 1;
      if (entry.breachMinutes !== null && entry.breachMinutes > maxBreachMinutes) {
        maxBreachMinutes = entry.breachMinutes;
      }
    }
  }

  return {
    kind: 'QUEUE_DEPTH',
    evaluatedAt: queue.evaluatedAt.toString(),
    totalWaiting: queue.entries.length,
    byCategory: byCategory as CategoryCounts,
    escalatedCount,
    slaBreachCount,
    slaBreachByCategory: slaBreachByCategory as CategoryCounts,
    maxWaitingMinutes,
    maxBreachMinutes,
  };
}
