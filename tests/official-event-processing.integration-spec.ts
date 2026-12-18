import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  parseAcceptanceExamples,
  parseEmergencyEventLine,
  type FullDayExample,
} from '@vitalflow/shared';
import {
  IngestEventStreamUseCase,
  type StreamProcessingSummary,
} from '../apps/api/src/application/events/ingest-event-stream.use-case';
import { ProcessEmergencyEventUseCase } from '../apps/api/src/application/events/process-emergency-event.use-case';
import { ClinicalTime } from '../apps/api/src/domain/value-objects/clinical-time';
import { ManualClock } from '../apps/api/src/infrastructure/clock/manual-clock';
import { readJsonlLines } from '../apps/api/src/infrastructure/ingestion/jsonl-file-source';
import { InMemoryUnitOfWork } from '../apps/api/src/infrastructure/persistence/in-memory/in-memory-unit-of-work';

/**
 * Contraste del motor de eventos (VF-003) con el dataset oficial local.
 * Las expectativas se leen de `ejemplos_aceptacion.json` en tiempo de ejecución; no se copian
 * payloads ni resultados oficiales al repositorio. Si los archivos no existen (CI), se omite.
 */
const OFFICIAL_DIR =
  process.env['VITALFLOW_OFFICIAL_DATA_DIR'] ?? resolve(__dirname, '..', 'data', 'official');
const EVENTS_FILE = resolve(OFFICIAL_DIR, 'eventos.jsonl');
const EXAMPLES_FILE = resolve(OFFICIAL_DIR, 'ejemplos_aceptacion.json');
const available = existsSync(EVENTS_FILE) && existsSync(EXAMPLES_FILE);

/** Filtra líneas posteriores al corte. Las líneas estructuralmente inválidas se conservan. */
async function* untilCutoff(lines: AsyncIterable<string>, cutoff: string): AsyncIterable<string> {
  for await (const line of lines) {
    const parsed = parseEmergencyEventLine(line);
    if (!parsed.ok || parsed.value.fecha_hora <= cutoff) {
      yield line;
    }
  }
}

function newEngine(clockAt: string): { uow: InMemoryUnitOfWork; ingest: IngestEventStreamUseCase } {
  const uow = new InMemoryUnitOfWork();
  const clock = new ManualClock(ClinicalTime.parse(clockAt));
  return {
    uow,
    ingest: new IngestEventStreamUseCase(new ProcessEmergencyEventUseCase(uow, clock)),
  };
}

/**
 * `describe.skip` sigue ejecutando el cuerpo del `describe` (registro de suites).
 * Por eso la lectura de archivos oficiales va en `beforeAll` / `it`, no en el cuerpo
 * de definición: si no, un CI sin `data/official` falla con ENOENT al cargar el módulo.
 */
(available ? describe : describe.skip)('Motor de eventos contra el dataset oficial (local)', () => {
  let examples: FullDayExample;

  beforeAll(() => {
    const parsed = parseAcceptanceExamples(JSON.parse(readFileSync(EXAMPLES_FILE, 'utf8')));
    if (!parsed.ok) {
      throw new Error('ejemplos_aceptacion.json no cumple la forma esperada');
    }
    examples = parsed.value.dia_completo;
  });

  describe('hasta el corte oficial', () => {
    let summary: StreamProcessingSummary;

    beforeAll(async () => {
      const { ingest } = newEngine(examples.corte);
      summary = await ingest.execute(untilCutoff(readJsonlLines(EVENTS_FILE), examples.corte));
    });

    it('debe procesar la cantidad oficial de eventos hasta el corte', () => {
      expect(summary.aborted).toBeNull();
      expect(summary.received).toBe(examples.eventos_hasta_el_corte);
    });

    it('debe ignorar la cantidad oficial de duplicados', () => {
      expect(summary.duplicates).toBe(examples.duplicados_ignorados);
    });

    it('debe rechazar exactamente los eventos oficiales, en el mismo orden', () => {
      expect(summary.rejectedEventIds).toEqual(examples.rechazados);
      expect(summary.rejectedStructural).toBe(0);
      expect(summary.conflicts).toBe(0);
    });

    it('debe cuadrar aceptados + duplicados + rechazados con los recibidos', () => {
      expect(summary.accepted + summary.duplicates + summary.rejectedState).toBe(summary.received);
    });
  });

  describe('día completo', () => {
    let summary: StreamProcessingSummary;
    let uow: InMemoryUnitOfWork;

    beforeAll(async () => {
      const engine = newEngine('2030-12-31T23:59');
      uow = engine.uow;
      summary = await engine.ingest.execute(readJsonlLines(EVENTS_FILE));
    });

    it('debe procesar el archivo completo sin interrupciones ni rechazos estructurales', () => {
      expect(summary.aborted).toBeNull();
      expect(summary.rejectedStructural).toBe(0);
      expect(summary.conflicts).toBe(0);
    });

    it('debe indexar un registro por event_id único y no duplicar efectos', () => {
      expect(uow.state.processedEvents.size).toBe(summary.received - summary.duplicates);
    });

    it('debe incluir los rechazos oficiales del corte entre los rechazos del día', () => {
      expect(summary.rejectedEventIds).toEqual(expect.arrayContaining([...examples.rechazados]));
    });

    it('debe ser determinista entre ejecuciones', async () => {
      const again = await newEngine('2030-12-31T23:59').ingest.execute(readJsonlLines(EVENTS_FILE));
      expect(again).toEqual(summary);
    });
  });

  describe('procesamiento histórico en orden cronológico (Q15)', () => {
    it('debe reproducir los resultados oficiales hasta el corte', async () => {
      const { ingest } = newEngine(examples.corte);
      const summary = await ingest.executeChronological(
        untilCutoff(readJsonlLines(EVENTS_FILE), examples.corte),
      );
      expect(summary.aborted).toBeNull();
      expect(summary.received).toBe(examples.eventos_hasta_el_corte);
      expect(summary.duplicates).toBe(examples.duplicados_ignorados);
      expect(summary.rejectedEventIds).toEqual(examples.rechazados);
    });

    it('debe coincidir línea a línea con la ingestión secuencial en el día completo', async () => {
      const reception = await newEngine('2030-12-31T23:59').ingest.execute(
        readJsonlLines(EVENTS_FILE),
      );
      const historical = await newEngine('2030-12-31T23:59').ingest.executeChronological(
        readJsonlLines(EVENTS_FILE),
      );
      const byLine = (s: StreamProcessingSummary) =>
        [...s.results].sort((a, b) => a.lineNumber - b.lineNumber);

      expect(historical.aborted).toBeNull();
      expect(byLine(historical)).toEqual(byLine(reception));
      // Hallazgo del dataset: no hay inversiones de fecha_hora, por lo que el plan no mueve líneas.
      expect(historical.ordering).toMatchObject({ movedLines: [], unkeyedLines: [] });
    });
  });
});
