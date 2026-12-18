import {
  planChronologicalOrder,
  type ChronologicalOrderEvidence,
  type SourceLine,
} from './chronological-order';
import type { EventProcessingResult } from './event-processing-result';
import type { ProcessEmergencyEventUseCase } from './process-emergency-event.use-case';

export interface StreamProcessingSummary {
  /**
   * Líneas no vacías procesadas (incluye duplicados y rechazos). Si el procesamiento se
   * interrumpe, no cuenta la línea que falló ni las siguientes.
   */
  readonly received: number;
  readonly accepted: number;
  readonly duplicates: number;
  readonly conflicts: number;
  readonly rejectedStructural: number;
  readonly rejectedState: number;
  /** `event_id` rechazados por estado o conflicto, en orden de procesamiento. */
  readonly rejectedEventIds: readonly string[];
  /** Resultado por línea, en orden de procesamiento. */
  readonly results: readonly LineResult[];
  /** Orden aplicado: recepción (sin reordenar) o cronológico con evidencia. */
  readonly ordering: OrderingEvidence;
  /** Presente si una falla de la fuente o de infraestructura detuvo el procesamiento. */
  readonly aborted: StreamAbort | null;
}

export type OrderingEvidence = { readonly mode: 'RECEPTION' } | ChronologicalOrderEvidence;

export interface LineResult {
  /** Número de línea en la fuente (1-based, contando líneas vacías). */
  readonly lineNumber: number;
  readonly result: EventProcessingResult;
}

export interface StreamAbort {
  /** `SOURCE`: no se pudo leer la línea; `PROCESSING`: falló un puerto al procesarla. */
  readonly stage: 'SOURCE' | 'PROCESSING';
  readonly lineNumber: number;
  readonly message: string;
}

const RECEPTION_ORDER: OrderingEvidence = { mode: 'RECEPTION' };

/**
 * Ingestión de eventos JSONL (VF-003) sobre el motor `ProcessEmergencyEventUseCase`.
 *
 * Dos modos (Q15), con el mismo motor, la misma validación y la misma semántica de duplicados:
 * - `execute`: **ingestión secuencial** en orden de recepción, uno a la vez, sin reordenar. Un
 *   evento con hora anterior al último del episodio se rechaza (`TEMPORAL_REGRESSION`).
 * - `executeChronological`: **procesamiento histórico de un archivo finito**: lee la fuente
 *   completa, ordena por `fecha_hora` con desempate estable por posición original y entrega la
 *   evidencia del reordenamiento en `ordering`.
 *
 * En ambos modos los rechazos de negocio no interrumpen el procesamiento. Una falla de
 * infraestructura o de la fuente lo **detiene** (Q17) y se informa en `aborted`; lo ya confirmado
 * se conserva y la línea fallida no deja efectos.
 */
export class IngestEventStreamUseCase {
  constructor(private readonly processEvent: ProcessEmergencyEventUseCase) {}

  async execute(lines: Iterable<string> | AsyncIterable<string>): Promise<StreamProcessingSummary> {
    const results: LineResult[] = [];
    const aborted = await consumeSource(lines, (entry) => this.processEntry(entry, results));
    return summarize(results, RECEPTION_ORDER, aborted);
  }

  /**
   * Si la fuente falla durante la lectura no se procesa nada: un archivo incompleto no se puede
   * ordenar de forma confiable.
   */
  async executeChronological(
    lines: Iterable<string> | AsyncIterable<string>,
  ): Promise<StreamProcessingSummary> {
    const entries: SourceLine[] = [];
    const sourceFailure = await consumeSource(lines, (entry) => {
      entries.push(entry);
      return Promise.resolve(null);
    });
    const plan = planChronologicalOrder(sourceFailure ? [] : entries);

    const results: LineResult[] = [];
    let aborted = sourceFailure;
    for (const entry of plan.ordered) {
      aborted = await this.processEntry(entry, results);
      if (aborted) {
        break;
      }
    }
    return summarize(results, plan.evidence, aborted);
  }

  private async processEntry(
    entry: SourceLine,
    results: LineResult[],
  ): Promise<StreamAbort | null> {
    try {
      results.push({
        lineNumber: entry.lineNumber,
        result: await this.processEvent.processLine(entry.line),
      });
      return null;
    } catch (error) {
      return abortAt('PROCESSING', entry.lineNumber, error);
    }
  }
}

/**
 * Recorre la fuente entregando cada línea no vacía a `handle`. Las excepciones de la propia fuente
 * (apertura o lectura) se capturan aquí, fuera del procesamiento, y se informan como `SOURCE`.
 * Si `handle` informa una falla, se cierra la fuente y se detiene el recorrido.
 */
async function consumeSource(
  lines: Iterable<string> | AsyncIterable<string>,
  handle: (entry: SourceLine) => Promise<StreamAbort | null>,
): Promise<StreamAbort | null> {
  let lineNumber = 0;
  let iterator: Iterator<string> | AsyncIterator<string>;
  try {
    iterator = isAsyncIterable(lines) ? lines[Symbol.asyncIterator]() : lines[Symbol.iterator]();
  } catch (error) {
    return abortAt('SOURCE', 1, error);
  }

  for (;;) {
    let next: IteratorResult<string>;
    try {
      next = await iterator.next();
    } catch (error) {
      return abortAt('SOURCE', lineNumber + 1, error);
    }
    if (next.done) {
      return null;
    }
    lineNumber += 1;
    if (next.value.trim() === '') {
      continue;
    }
    const aborted = await handle({ lineNumber, line: next.value });
    if (aborted) {
      await closeQuietly(iterator);
      return aborted;
    }
  }
}

function isAsyncIterable(
  lines: Iterable<string> | AsyncIterable<string>,
): lines is AsyncIterable<string> {
  return Symbol.asyncIterator in lines;
}

async function closeQuietly(iterator: Iterator<string> | AsyncIterator<string>): Promise<void> {
  try {
    await iterator.return?.();
  } catch {
    // La causa informada es la falla de procesamiento; un error al cerrar la fuente no la reemplaza.
  }
}

function abortAt(stage: StreamAbort['stage'], lineNumber: number, error: unknown): StreamAbort {
  return { stage, lineNumber, message: error instanceof Error ? error.message : String(error) };
}

function summarize(
  results: readonly LineResult[],
  ordering: OrderingEvidence,
  aborted: StreamAbort | null,
): StreamProcessingSummary {
  const count = (outcome: EventProcessingResult['outcome']) =>
    results.filter(({ result }) => result.outcome === outcome).length;
  const rejectedEventIds = results.flatMap(({ result }) =>
    result.outcome === 'REJECTED_STATE' || result.outcome === 'CONFLICT' ? [result.eventId] : [],
  );
  return {
    received: results.length,
    accepted: count('ACCEPTED'),
    duplicates: count('DUPLICATE'),
    conflicts: count('CONFLICT'),
    rejectedStructural: count('REJECTED_STRUCTURAL'),
    rejectedState: count('REJECTED_STATE'),
    rejectedEventIds,
    results,
    ordering,
    aborted,
  };
}
