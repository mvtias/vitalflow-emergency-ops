import { parseEmergencyEventLine } from '@vitalflow/shared';
import type { SaturationAlert } from '../../domain/alerts/saturation-policy';
import type { EscalationPolicy } from '../../domain/policies/escalation-policy';
import type { TargetTimePolicy } from '../../domain/policies/target-time-policy';
import type { WaitingQueue } from '../../domain/queue/waiting-queue';
import { ClinicalTime } from '../../domain/value-objects/clinical-time';
import type { PatientId } from '../../domain/value-objects/identifiers';
import { ListSaturationAlertsUseCase } from '../alerts/list-saturation-alerts.use-case';
import { OperationalRules } from '../alerts/operational-rules';
import { EvaluateEscalationsUseCase } from '../escalation/evaluate-escalations.use-case';
import { IngestEventStreamUseCase, type StreamAbort } from '../events/ingest-event-stream.use-case';
import { ProcessEmergencyEventUseCase } from '../events/process-emergency-event.use-case';
import type { Clock } from '../ports/clock.port';
import type { UnitOfWork } from '../ports/unit-of-work.port';
import type { WaitingEpisodesReader } from '../ports/waiting-episodes.reader.port';
import { GetWaitingQueueUseCase } from '../queue/get-waiting-queue.use-case';

/** Orden de procesamiento del replay (Q15): el de recepción o el cronológico por `fecha_hora`. */
export type ReplayMode = 'RECEPTION' | 'CHRONOLOGICAL';

/**
 * Hasta dónde se reproduce: un corte (eventos con `fecha_hora` ≤ corte, evaluación en el corte) o
 * el stream completo (evaluación en la última `fecha_hora` válida).
 */
export type ReplayTarget = { readonly cutoff: ClinicalTime } | { readonly cutoff: 'END_OF_STREAM' };

export interface ReplayIngestion {
  /** Líneas seleccionadas para el replay (las no interpretables se conservan: se informan). */
  readonly selectedLines: number;
  readonly received: number;
  readonly accepted: number;
  readonly duplicates: number;
  readonly conflicts: number;
  readonly rejectedStructural: number;
  readonly rejectedState: number;
  readonly rejectedEventIds: readonly string[];
  /** Eventos aceptados cuya evaluación operacional se omitió por llegar tarde (Q31). */
  readonly operationalSkips: number;
  readonly aborted: StreamAbort | null;
}

/** Resultado reproducible de un replay: insumo de las comparaciones golden (VF-013/VF-015). */
export interface ReplayReport {
  readonly mode: ReplayMode;
  /** Instante de evaluación: el corte, o la última `fecha_hora` válida del stream. */
  readonly evaluatedAt: ClinicalTime;
  readonly ingestion: ReplayIngestion;
  /** Escalamientos pendientes aplicados en el instante de evaluación (además de los por evento). */
  readonly escalatedAtEvaluation: readonly PatientId[];
  readonly queue: WaitingQueue;
  readonly alerts: readonly SaturationAlert[];
}

export interface ReplayDependencies {
  /** Unidad de trabajo sobre un almacén **vacío**: el replay reconstruye el estado desde cero. */
  readonly unitOfWork: UnitOfWork;
  /** Lectura de pacientes en espera sobre el mismo almacén. */
  readonly reader: WaitingEpisodesReader;
  readonly targets: TargetTimePolicy;
  readonly escalationPolicy: EscalationPolicy;
}

/**
 * Selecciona las líneas hasta el corte (inclusive). Una línea que no cumple el contrato no tiene
 * hora confiable: se conserva para que el motor la rechace e informe, igual que en la ingestión.
 */
export function selectUpToCutoff(lines: readonly string[], cutoff: ClinicalTime): string[] {
  return lines.filter((line) => {
    const parsed = parseEmergencyEventLine(line);
    return !parsed.ok || !cutoff.isBefore(ClinicalTime.parse(parsed.value.fecha_hora));
  });
}

/** Última `fecha_hora` válida del stream, o `null` si no hay eventos válidos. */
export function latestEventTime(lines: readonly string[]): ClinicalTime | null {
  let latest: ClinicalTime | null = null;
  for (const line of lines) {
    const parsed = parseEmergencyEventLine(line);
    if (parsed.ok) {
      const time = ClinicalTime.parse(parsed.value.fecha_hora);
      if (latest === null || latest.isBefore(time)) {
        latest = time;
      }
    }
  }
  return latest;
}

/**
 * Replay determinista del stream de eventos (VF-013).
 *
 * Reconstruye el estado con el motor completo existente, sin reglas nuevas:
 * 1. selecciona los eventos hasta el corte;
 * 2. los procesa con `ProcessEmergencyEventUseCase` y `OperationalRules` (escalamientos y
 *    saturación en la hora de cada evento aceptado), en orden de recepción o cronológico (Q15);
 * 3. aplica en el instante de evaluación los escalamientos que vencen entre el último evento y el
 *    corte (`EvaluateEscalationsUseCase`);
 * 4. proyecta la cola en ese instante y lista las alertas emitidas.
 *
 * El reloj es fijo (el instante de evaluación): el mismo stream, corte y modo producen siempre el
 * mismo informe. Las expectativas oficiales nunca son entrada: solo se comparan después
 * (`compareReplay`).
 */
export class ReplayToCutoffUseCase {
  constructor(private readonly deps: ReplayDependencies) {}

  async execute(
    lines: readonly string[],
    target: ReplayTarget,
    mode: ReplayMode = 'RECEPTION',
  ): Promise<ReplayReport> {
    const evaluatedAt = target.cutoff === 'END_OF_STREAM' ? latestEventTime(lines) : target.cutoff;
    if (evaluatedAt === null) {
      throw new RangeError('El stream no contiene eventos válidos: no hay instante de evaluación.');
    }
    const selected =
      target.cutoff === 'END_OF_STREAM' ? [...lines] : selectUpToCutoff(lines, evaluatedAt);
    const clock: Clock = { now: () => evaluatedAt };

    const engine = new ProcessEmergencyEventUseCase(
      this.deps.unitOfWork,
      clock,
      new OperationalRules(this.deps.escalationPolicy),
    );
    const ingest = new IngestEventStreamUseCase(engine);
    const summary =
      mode === 'CHRONOLOGICAL'
        ? await ingest.executeChronological(selected)
        : await ingest.execute(selected);

    const operationalSkips = summary.results.filter(
      ({ result }) => result.outcome === 'ACCEPTED' && result.operational?.kind === 'SKIPPED',
    ).length;
    const ingestion: ReplayIngestion = {
      selectedLines: selected.length,
      received: summary.received,
      accepted: summary.accepted,
      duplicates: summary.duplicates,
      conflicts: summary.conflicts,
      rejectedStructural: summary.rejectedStructural,
      rejectedState: summary.rejectedState,
      rejectedEventIds: summary.rejectedEventIds,
      operationalSkips,
      aborted: summary.aborted,
    };
    if (summary.aborted !== null) {
      // Estado parcial: no se evalúa ni proyecta sobre un replay interrumpido (Q17).
      return {
        mode,
        evaluatedAt,
        ingestion,
        escalatedAtEvaluation: [],
        queue: { evaluatedAt, entries: [] },
        alerts: await new ListSaturationAlertsUseCase(this.deps.unitOfWork).execute(),
      };
    }

    const escalation = await new EvaluateEscalationsUseCase(
      this.deps.unitOfWork,
      this.deps.reader,
      clock,
      this.deps.escalationPolicy,
    ).execute();
    const queue = await new GetWaitingQueueUseCase(
      this.deps.reader,
      clock,
      this.deps.targets,
    ).execute();
    const alerts = await new ListSaturationAlertsUseCase(this.deps.unitOfWork).execute();

    return {
      mode,
      evaluatedAt,
      ingestion,
      escalatedAtEvaluation: escalation.escalated.map((applied) => applied.patientId),
      queue,
      alerts,
    };
  }
}
