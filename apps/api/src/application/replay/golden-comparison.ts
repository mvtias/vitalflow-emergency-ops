import type { AcceptanceExamples, ExpectedQueueItem } from '@vitalflow/shared';
import { ClinicalTime } from '../../domain/value-objects/clinical-time';
import { toExternalAlertTimestamp } from '../alerts/list-saturation-alerts.use-case';
import type { ReplayReport, ReplayTarget } from './replay-to-cutoff.use-case';

/**
 * Cómo comparar la cola:
 * - `EXACT`: la cola completa, en orden, con la forma oficial.
 * - `RELATIVE_ORDER`: solo los pacientes esperados, en el orden en que aparecen en la cola real
 *   (los ejemplos de 11:05 nombran una selección de pacientes).
 */
export type QueueComparisonMode = 'EXACT' | 'RELATIVE_ORDER';

/** Expectativa golden de un replay. Todo campo ausente no se compara. */
export interface ReplayExpectation {
  readonly received?: number;
  readonly duplicatesIgnored?: number;
  /** Se compara como conjunto (el orden de rechazo depende del modo de replay). */
  readonly rejectedEventIds?: readonly string[];
  readonly queue?: {
    readonly mode: QueueComparisonMode;
    readonly items: readonly ExpectedQueueItem[];
  };
  /** Horas de las alertas, en orden (`YYYY-MM-DDTHH:MM`). */
  readonly alertTimestamps?: readonly string[];
}

export interface ReplayDifference {
  readonly field: string;
  readonly expected: unknown;
  readonly actual: unknown;
}

/** Forma comparable de una entrada de cola; `motivo` solo si la expectativa lo trae. */
interface ComparableQueueItem {
  readonly paciente_id: string;
  readonly categoria_efectiva: number;
  readonly escalada: boolean;
  readonly motivo?: string | null;
}

/**
 * Compara un informe de replay con una expectativa golden (VF-013). Devuelve las diferencias; una
 * lista vacía significa coincidencia. Un replay interrumpido siempre es una diferencia.
 */
export function compareReplay(
  report: ReplayReport,
  expectation: ReplayExpectation,
): ReplayDifference[] {
  const differences: ReplayDifference[] = [];
  const check = (field: string, expected: unknown, actual: unknown) => {
    if (JSON.stringify(expected) !== JSON.stringify(actual)) {
      differences.push({ field, expected, actual });
    }
  };

  check('ingestion.aborted', null, report.ingestion.aborted);
  if (expectation.received !== undefined) {
    check('ingestion.received', expectation.received, report.ingestion.received);
  }
  if (expectation.duplicatesIgnored !== undefined) {
    check('ingestion.duplicates', expectation.duplicatesIgnored, report.ingestion.duplicates);
  }
  if (expectation.rejectedEventIds !== undefined) {
    check(
      'ingestion.rejectedEventIds',
      [...expectation.rejectedEventIds].sort(),
      [...report.ingestion.rejectedEventIds].sort(),
    );
  }
  if (expectation.queue !== undefined) {
    const expected = expectation.queue.items.map(comparableExpected);
    const withReason = new Set(
      expectation.queue.items
        .filter((item) => typeof item.motivo === 'string')
        .map((item) => item.paciente_id),
    );
    let actual = report.queue.entries.map((entry): ComparableQueueItem => {
      const base = {
        paciente_id: entry.patientId,
        categoria_efectiva: entry.effectiveCategory.value,
        escalada: entry.escalated,
      };
      return withReason.has(entry.patientId)
        ? { ...base, motivo: entry.escalation?.reason ?? null }
        : base;
    });
    if (expectation.queue.mode === 'RELATIVE_ORDER') {
      const ids = new Set(expected.map((item) => item.paciente_id));
      actual = actual.filter((item) => ids.has(item.paciente_id));
    }
    check(`queue (${expectation.queue.mode})`, expected, actual);
  }
  if (expectation.alertTimestamps !== undefined) {
    check('alerts', expectation.alertTimestamps, report.alerts.map(toExternalAlertTimestamp));
  }
  return differences;
}

function comparableExpected(item: ExpectedQueueItem): ComparableQueueItem {
  const base = {
    paciente_id: item.paciente_id,
    categoria_efectiva: item.categoria_efectiva,
    escalada: item.escalada,
  };
  return typeof item.motivo === 'string' ? { ...base, motivo: item.motivo } : base;
}

/** Un caso golden: hasta dónde reproducir y qué comparar. */
export interface GoldenCase {
  readonly name: string;
  readonly target: ReplayTarget;
  readonly expectation: ReplayExpectation;
}

/**
 * Traduce `ejemplos_aceptacion.json` (contrato `AcceptanceExamples`) a casos golden, sin copiar
 * valores en el código: los valores vienen del archivo local en tiempo de ejecución.
 *
 * - Corte de criterios 1 y 2: cola en orden relativo de los pacientes nombrados (con motivo).
 * - Corte del día completo: eventos recibidos, duplicados ignorados, rechazos y cola exacta.
 * - Stream completo: alertas de saturación a lo largo del día.
 */
export function goldenCasesFromAcceptanceExamples(examples: AcceptanceExamples): GoldenCase[] {
  const fullDay = examples.dia_completo;
  return [
    {
      name: 'criterios_1_y_2',
      target: { cutoff: ClinicalTime.parse(examples.criterios_1_y_2.corte) },
      expectation: {
        queue: { mode: 'RELATIVE_ORDER', items: examples.criterios_1_y_2.cola_esperada },
      },
    },
    {
      name: 'dia_completo (corte)',
      target: { cutoff: ClinicalTime.parse(fullDay.corte) },
      expectation: {
        received: fullDay.eventos_hasta_el_corte,
        duplicatesIgnored: fullDay.duplicados_ignorados,
        rejectedEventIds: fullDay.rechazados,
        queue: { mode: 'EXACT', items: fullDay.cola_esperada },
      },
    },
    {
      name: 'dia_completo (alertas)',
      target: { cutoff: 'END_OF_STREAM' },
      expectation: { alertTimestamps: fullDay.alertas_saturacion_a_lo_largo_del_dia },
    },
  ];
}
