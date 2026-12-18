import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import {
  canonicalizeEmergencyEvent,
  parseAcceptanceExamples,
  parseEmergencyEventLine,
  type FullDayExample,
} from '@vitalflow/shared';
import { IngestEventStreamUseCase } from '../../apps/api/src/application/events/ingest-event-stream.use-case';
import { ProcessEmergencyEventUseCase } from '../../apps/api/src/application/events/process-emergency-event.use-case';
import type { ProcessedEventEntry } from '../../apps/api/src/application/ports/processed-event-store.port';
import { classifyRepeatedEvent } from '../../apps/api/src/domain/events/idempotency';
import { ClinicalTime } from '../../apps/api/src/domain/value-objects/clinical-time';
import { eventId, patientId } from '../../apps/api/src/domain/value-objects/identifiers';
import { ManualClock } from '../../apps/api/src/infrastructure/clock/manual-clock';
import { InMemoryUnitOfWork } from '../../apps/api/src/infrastructure/persistence/in-memory/in-memory-unit-of-work';
import { PrismaProcessedEventStore } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-processed-event.store';
import {
  createMigratedSchema,
  describeWithDatabase,
  dropTestSchema,
  newClient,
} from './test-database';

/**
 * Contraste de la idempotencia persistente (VF-004) con el dataset oficial local.
 *
 * Alcance: demuestra el **adaptador** PostgreSQL de `ProcessedEventStore`. El resultado de cada
 * evento (aceptado o rechazado) lo decide el motor de VF-003 en memoria y aquí solo se registra;
 * no es una prueba de extremo a extremo del motor con persistencia (episodios: VF-005; unidad de
 * trabajo transaccional: VF-011). Las expectativas se leen en tiempo de ejecución; no se copian
 * payloads ni resultados oficiales. Se omite si faltan los archivos oficiales o la base de datos.
 */
const OFFICIAL_DIR =
  process.env['VITALFLOW_OFFICIAL_DATA_DIR'] ?? resolve(__dirname, '..', '..', 'data', 'official');
const EVENTS_FILE = resolve(OFFICIAL_DIR, 'eventos.jsonl');
const EXAMPLES_FILE = resolve(OFFICIAL_DIR, 'ejemplos_aceptacion.json');
const officialAvailable = existsSync(EVENTS_FILE) && existsSync(EXAMPLES_FILE);

interface PersistCount {
  inserted: number;
  duplicates: number;
  conflicts: number;
  structural: number;
}

const plain = (e: ProcessedEventEntry | undefined | null) =>
  e == null ? null : { ...e, occurredAt: e.occurredAt.toString() };

const SUITE = 'Idempotencia persistente contra el dataset oficial (local, VF-004)';

function suite(baseUrl: () => string): void {
  let examples: FullDayExample;
  let lines: string[];
  let decisions: ReadonlyMap<string, ProcessedEventEntry>;
  const schemas: string[] = [];
  const clients: PrismaClient[] = [];

  /** Registra las líneas en orden; clasifica las repeticiones como lo hace el motor. */
  async function persist(store: PrismaProcessedEventStore, input: readonly string[]) {
    const count: PersistCount = { inserted: 0, duplicates: 0, conflicts: 0, structural: 0 };
    for (const line of input) {
      const parsed = parseEmergencyEventLine(line);
      if (!parsed.ok) {
        count.structural += 1; // no se indexa
        continue;
      }
      const record = parsed.value;
      const decision = decisions.get(record.event_id);
      if (decision === undefined) {
        throw new Error(`El motor no registró ${record.event_id}`);
      }
      const fingerprint = canonicalizeEmergencyEvent(record);
      const result = await store.insertIfAbsent({
        eventId: eventId(record.event_id),
        patientId: patientId(record.paciente_id),
        occurredAt: ClinicalTime.parse(record.fecha_hora),
        fingerprint,
        outcome: decision.outcome,
        rejectionCode: decision.rejectionCode,
      });
      if (result === 'INSERTED') {
        count.inserted += 1;
      } else {
        const stored = await store.findById(eventId(record.event_id));
        const kind = classifyRepeatedEvent(stored!.fingerprint, fingerprint);
        count[kind === 'DUPLICATE' ? 'duplicates' : 'conflicts'] += 1;
      }
    }
    return count;
  }

  async function freshStore(): Promise<{ client: PrismaClient; url: string }> {
    const { schema, url } = await createMigratedSchema(baseUrl());
    schemas.push(schema);
    const client = newClient(url);
    clients.push(client);
    return { client, url };
  }

  const untilCutoff = () =>
    lines.filter((line) => {
      const parsed = parseEmergencyEventLine(line);
      return !parsed.ok || parsed.value.fecha_hora <= examples.corte;
    });
  const distinctIds = (input: readonly string[]) =>
    new Set(
      input.flatMap((line) => {
        const parsed = parseEmergencyEventLine(line);
        return parsed.ok ? [parsed.value.event_id] : [];
      }),
    ).size;

  beforeAll(async () => {
    const parsed = parseAcceptanceExamples(JSON.parse(readFileSync(EXAMPLES_FILE, 'utf8')));
    if (!parsed.ok) {
      throw new Error('ejemplos_aceptacion.json no cumple la forma esperada');
    }
    examples = parsed.value.dia_completo;
    lines = readFileSync(EVENTS_FILE, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '');

    // Decisiones de referencia del motor de VF-003 (en memoria) para el día completo.
    const uow = new InMemoryUnitOfWork();
    await new IngestEventStreamUseCase(
      new ProcessEmergencyEventUseCase(uow, new ManualClock(ClinicalTime.parse(examples.corte))),
    ).execute(lines);
    decisions = new Map([...uow.state.processedEvents].map(([id, entry]) => [id as string, entry]));
  });

  afterAll(async () => {
    await Promise.all(clients.map((c) => c.$disconnect()));
    for (const schema of schemas) {
      await dropTestSchema(baseUrl(), schema);
    }
  });

  it('debe ignorar la cantidad oficial de duplicados hasta el corte', async () => {
    const { client } = await freshStore();
    const cutoffLines = untilCutoff();

    const count = await persist(new PrismaProcessedEventStore(client), cutoffLines);

    expect(cutoffLines).toHaveLength(examples.eventos_hasta_el_corte);
    expect(count).toEqual({
      inserted: examples.eventos_hasta_el_corte - examples.duplicados_ignorados,
      duplicates: examples.duplicados_ignorados,
      conflicts: 0,
      structural: 0,
    });
    const rejected = await client.processedEvent.findMany({
      where: { outcome: 'REJECTED' },
      select: { eventId: true },
    });
    expect(rejected.map((r) => r.eventId).sort()).toEqual([...examples.rechazados].sort());
  });

  it('debe registrar un event_id único por fila en el día completo', async () => {
    const { client } = await freshStore();

    const count = await persist(new PrismaProcessedEventStore(client), lines);

    const unique = distinctIds(lines);
    expect(count).toEqual({
      inserted: unique,
      duplicates: lines.length - unique,
      conflicts: 0,
      structural: 0,
    });
    expect(await client.processedEvent.count()).toBe(unique);
  });

  it('debe conservar la idempotencia tras reiniciar el cliente entre el corte y el día completo', async () => {
    const { client, url } = await freshStore();
    await persist(new PrismaProcessedEventStore(client), untilCutoff());
    await client.$disconnect();

    const restarted = newClient(url);
    clients.push(restarted);
    const count = await persist(new PrismaProcessedEventStore(restarted), lines);

    const uniqueBefore = examples.eventos_hasta_el_corte - examples.duplicados_ignorados;
    expect(count.inserted).toBe(distinctIds(lines) - uniqueBefore);
    expect(count.duplicates).toBe(lines.length - count.inserted);
    expect(count.conflicts).toBe(0);
    expect(await restarted.processedEvent.count()).toBe(distinctIds(lines));
  });

  it('debe persistir cada registro igual a la referencia en memoria del motor', async () => {
    const { client } = await freshStore();
    const store = new PrismaProcessedEventStore(client);
    await persist(store, lines);

    for (const [id, expected] of decisions) {
      expect(plain(await store.findById(eventId(id)))).toEqual(plain(expected));
    }
  });
}

if (officialAvailable) {
  describeWithDatabase(SUITE, suite);
} else {
  describe.skip(SUITE, () => suite(() => ''));
}
