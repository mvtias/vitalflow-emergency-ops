import type { EmergencyEventRecord, TriageCategoryValue } from '@vitalflow/shared';
import {
  ReplayToCutoffUseCase,
  type ReplayDependencies,
  type ReplayMode,
  type ReplayReport,
  type ReplayTarget,
} from './replay-to-cutoff.use-case';

export interface ReplayBenchmarkOptions {
  readonly datasetLabel: string;
  readonly lines: readonly string[];
  readonly target?: ReplayTarget;
  readonly mode?: ReplayMode;
  readonly warmupIterations?: number;
  readonly measuredIterations: number;
  readonly createDependencies: () => Promise<ReplayDependencies> | ReplayDependencies;
  readonly disposeDependencies?: (deps: ReplayDependencies) => Promise<void> | void;
  readonly nowMs?: () => number;
}

export interface ReplayBenchmarkSummary {
  readonly datasetLabel: string;
  readonly mode: ReplayMode;
  readonly eventLines: number;
  readonly warmupIterations: number;
  readonly measuredIterations: number;
  readonly samplesMs: readonly number[];
  readonly minMs: number;
  readonly medianMs: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly meanMs: number;
  readonly eventsPerSecond: number;
  readonly lastIngestion: {
    readonly received: number;
    readonly accepted: number;
    readonly duplicates: number;
    readonly rejectedState: number;
    readonly rejectedStructural: number;
    readonly operationalSkips: number;
  };
  readonly queueLength: number;
  readonly alertsCount: number;
}

/**
 * Genera un stream sintético determinista de un día completo (fecha ficticia `2030-01-15`,
 * pacientes `PAC-B###`, sin datos oficiales) para medir rendimiento reproducible del replay (VF-017).
 *
 * Incluye llegadas, triages C1–C5, inicios de atención, altas/hospitalizaciones, ~3 % de eventos
 * duplicados y eventos de estado inválidos para ejercer todas las ramas del motor.
 */
export function generateSyntheticFullDayStream(patientCount = 100): string[] {
  if (!Number.isInteger(patientCount) || patientCount <= 0) {
    throw new RangeError('patientCount debe ser un entero positivo.');
  }

  const lines: string[] = [];
  let seq = 1;
  const nextEventId = () => `EV-B${String(seq++).padStart(4, '0')}`;
  const formatTime = (totalMinutes: number): string => {
    const clamped = Math.min(totalMinutes, 23 * 60 + 59);
    const hours = Math.floor(clamped / 60);
    const minutes = clamped % 60;
    return `2030-01-15T${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
  };

  const categories: readonly TriageCategoryValue[] = [3, 4, 3, 2, 5, 3, 4, 1, 3, 4];
  const rawEvents: Array<{
    readonly minute: number;
    readonly order: number;
    readonly record: EmergencyEventRecord;
  }> = [];
  let order = 0;

  for (let i = 0; i < patientCount; i += 1) {
    const patient = `PAC-B${String(i + 1).padStart(3, '0')}`;
    const arrivalMinute = 7 * 60 + Math.floor((i * 10 * 60) / patientCount);
    const triageMinute = arrivalMinute + 5;
    const category = categories[i % categories.length]!;

    const arrival: EmergencyEventRecord = {
      event_id: nextEventId(),
      tipo: 'llegada',
      paciente_id: patient,
      fecha_hora: formatTime(arrivalMinute),
    };
    rawEvents.push({ minute: arrivalMinute, order: order++, record: arrival });

    const triage: EmergencyEventRecord = {
      event_id: nextEventId(),
      tipo: 'triage',
      paciente_id: patient,
      fecha_hora: formatTime(triageMinute),
      categoria: category,
    };
    rawEvents.push({ minute: triageMinute, order: order++, record: triage });

    // Duplicado sintético determinista cada 10 pacientes.
    if (i % 10 === 0) {
      rawEvents.push({ minute: triageMinute + 1, order: order++, record: triage });
    }

    // 65 % de los pacientes inicia atención y egresa; 35 % permanece en espera (ejerce cola/alertas).
    if (i % 20 < 13) {
      const careStartMinute = triageMinute + 20 + (i % 4) * 10;
      const careStart: EmergencyEventRecord = {
        event_id: nextEventId(),
        tipo: 'inicio_atencion',
        paciente_id: patient,
        fecha_hora: formatTime(careStartMinute),
        box: `BOX-${String((i % 8) + 1)}`,
      };
      rawEvents.push({ minute: careStartMinute, order: order++, record: careStart });

      const endMinute = careStartMinute + 25;
      const closeEvent: EmergencyEventRecord =
        i % 5 === 0
          ? {
              event_id: nextEventId(),
              tipo: 'hospitalizacion',
              paciente_id: patient,
              fecha_hora: formatTime(endMinute),
            }
          : {
              event_id: nextEventId(),
              tipo: 'alta',
              paciente_id: patient,
              fecha_hora: formatTime(endMinute),
            };
      rawEvents.push({ minute: endMinute, order: order++, record: closeEvent });
    }
  }

  // Un evento inválido de estado para ejercer la rama de rechazo sin abortar.
  const orphanDischarge: EmergencyEventRecord = {
    event_id: nextEventId(),
    tipo: 'alta',
    paciente_id: 'PAC-B999',
    fecha_hora: '2030-01-15T18:00',
  };
  rawEvents.push({ minute: 18 * 60, order: order++, record: orphanDischarge });

  // Orden cronológico realista de recepción (evita retrocesos de reloj y saltos operativos).
  rawEvents.sort((a, b) => a.minute - b.minute || a.order - b.order);
  for (const item of rawEvents) {
    lines.push(JSON.stringify(item.record));
  }

  return lines;
}

/**
 * Ejecuta un benchmark reproducible del replay completo o hasta un corte (VF-017).
 * Cada iteración construye un almacén limpio mediante `createDependencies`.
 */
export async function runReplayBenchmark(
  options: ReplayBenchmarkOptions,
): Promise<ReplayBenchmarkSummary> {
  const warmupIterations = options.warmupIterations ?? 1;
  const { measuredIterations } = options;
  if (!Number.isInteger(warmupIterations) || warmupIterations < 0) {
    throw new RangeError('warmupIterations debe ser un entero mayor o igual a 0.');
  }
  if (!Number.isInteger(measuredIterations) || measuredIterations <= 0) {
    throw new RangeError('measuredIterations debe ser un entero positivo.');
  }

  const target: ReplayTarget = options.target ?? { cutoff: 'END_OF_STREAM' };
  const mode: ReplayMode = options.mode ?? 'RECEPTION';
  const nowMs = options.nowMs ?? (() => performance.now());

  const runOnce = async (): Promise<{
    readonly durationMs: number;
    readonly report: ReplayReport;
  }> => {
    const deps = await options.createDependencies();
    try {
      const started = nowMs();
      const report = await new ReplayToCutoffUseCase(deps).execute(options.lines, target, mode);
      const durationMs = Math.max(0, nowMs() - started);
      if (report.ingestion.aborted !== null) {
        throw new Error(
          `El replay del benchmark se interrumpió en línea ${String(report.ingestion.aborted.lineNumber)}: ${report.ingestion.aborted.message}`,
        );
      }
      return { durationMs, report };
    } finally {
      await options.disposeDependencies?.(deps);
    }
  };

  for (let i = 0; i < warmupIterations; i += 1) {
    await runOnce();
  }

  const samplesMs: number[] = [];
  let lastReport!: ReplayReport;
  for (let i = 0; i < measuredIterations; i += 1) {
    const { durationMs, report } = await runOnce();
    samplesMs.push(round2(durationMs));
    lastReport = report;
  }

  const sorted = [...samplesMs].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, value) => acc + value, 0);
  const meanMs = sum / sorted.length;
  const eventsPerSecond = meanMs <= 0 ? 0 : (options.lines.length * 1000) / meanMs;

  return {
    datasetLabel: options.datasetLabel,
    mode,
    eventLines: options.lines.length,
    warmupIterations,
    measuredIterations,
    samplesMs,
    minMs: sorted[0]!,
    medianMs: round2(percentile(sorted, 0.5)),
    p95Ms: round2(percentile(sorted, 0.95)),
    maxMs: sorted[sorted.length - 1]!,
    meanMs: round2(meanMs),
    eventsPerSecond: round2(eventsPerSecond),
    lastIngestion: {
      received: lastReport.ingestion.received,
      accepted: lastReport.ingestion.accepted,
      duplicates: lastReport.ingestion.duplicates,
      rejectedState: lastReport.ingestion.rejectedState,
      rejectedStructural: lastReport.ingestion.rejectedStructural,
      operationalSkips: lastReport.ingestion.operationalSkips,
    },
    queueLength: lastReport.queue.entries.length,
    alertsCount: lastReport.alerts.length,
  };
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 1) {
    return sorted[0]!;
  }
  const rank = p * (sorted.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  const weight = rank - low;
  return sorted[low]! * (1 - weight) + sorted[high]! * weight;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
