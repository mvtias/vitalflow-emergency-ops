import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import {
  parseAcceptanceExamples,
  parseEmergencyEventLine,
  type FullDayExample,
} from '@vitalflow/shared';
import {
  IngestEventStreamUseCase,
  type StreamProcessingSummary,
} from '../../apps/api/src/application/events/ingest-event-stream.use-case';
import { ProcessEmergencyEventUseCase } from '../../apps/api/src/application/events/process-emergency-event.use-case';
import type { UnitOfWork } from '../../apps/api/src/application/ports/unit-of-work.port';
import { ClinicalTime } from '../../apps/api/src/domain/value-objects/clinical-time';
import { ManualClock } from '../../apps/api/src/infrastructure/clock/manual-clock';
import { InMemoryUnitOfWork } from '../../apps/api/src/infrastructure/persistence/in-memory/in-memory-unit-of-work';
import { fromEpisodeRow } from '../../apps/api/src/infrastructure/persistence/prisma/patient-episode.mapper';
import { PrismaUnitOfWork } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-unit-of-work';
import {
  createMigratedSchema,
  describeWithDatabase,
  dropTestSchema,
  newClient,
} from './test-database';

/**
 * Motor completo (VF-003) sobre persistencia PostgreSQL real (VF-005) contra el dataset oficial
 * local. Evento procesado, episodio y auditoría se confirman en la misma transacción. Las
 * expectativas se leen en tiempo de ejecución; los demás conteos se derivan del archivo y de la
 * ejecución de referencia en memoria. Se omite si faltan los archivos oficiales o la base.
 */
const OFFICIAL_DIR =
  process.env['VITALFLOW_OFFICIAL_DATA_DIR'] ?? resolve(__dirname, '..', '..', 'data', 'official');
const EVENTS_FILE = resolve(OFFICIAL_DIR, 'eventos.jsonl');
const EXAMPLES_FILE = resolve(OFFICIAL_DIR, 'ejemplos_aceptacion.json');
const officialAvailable = existsSync(EVENTS_FILE) && existsSync(EXAMPLES_FILE);
const SUITE = 'Motor con persistencia PostgreSQL contra el dataset oficial (local, VF-005)';

async function businessState(client: PrismaClient) {
  return {
    processed: await client.processedEvent.findMany({ orderBy: { eventId: 'asc' } }),
    episodes: await client.patientEpisode.findMany({ orderBy: { patientId: 'asc' } }),
  };
}

const comparable = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;

function suite(baseUrl: () => string): void {
  let examples: FullDayExample;
  let lines: string[];
  let reference: { summary: StreamProcessingSummary; uow: InMemoryUnitOfWork };
  const schemas: string[] = [];
  const clients: PrismaClient[] = [];

  const run = (uow: UnitOfWork, input: readonly string[]) =>
    new IngestEventStreamUseCase(
      new ProcessEmergencyEventUseCase(uow, new ManualClock(ClinicalTime.parse(examples.corte))),
    ).execute(input);

  async function fresh(): Promise<{ client: PrismaClient; url: string }> {
    const { schema, url } = await createMigratedSchema(baseUrl());
    schemas.push(schema);
    const client = newClient(url);
    clients.push(client);
    return { client, url };
  }

  const distinctIds = (input: readonly string[]) =>
    new Set(
      input.flatMap((l) => {
        const parsed = parseEmergencyEventLine(l);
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
      .filter((l) => l.trim() !== '');
    const uow = new InMemoryUnitOfWork();
    reference = { summary: await run(uow, lines), uow };
  }, 60_000);

  afterAll(async () => {
    await Promise.all(clients.map((c) => c.$disconnect()));
    for (const schema of schemas) {
      await dropTestSchema(baseUrl(), schema);
    }
  });

  it('debe reproducir los resultados oficiales hasta el corte', async () => {
    const { client } = await fresh();
    const cutoff = lines.filter((l) => {
      const parsed = parseEmergencyEventLine(l);
      return !parsed.ok || parsed.value.fecha_hora <= examples.corte;
    });

    const summary = await run(new PrismaUnitOfWork(client), cutoff);

    expect(summary.aborted).toBeNull();
    expect(summary.received).toBe(examples.eventos_hasta_el_corte);
    expect(summary.duplicates).toBe(examples.duplicados_ignorados);
    expect(summary.rejectedEventIds).toEqual(examples.rechazados);
    expect(summary).toMatchObject({ rejectedStructural: 0, conflicts: 0 });
    expect(await client.processedEvent.count()).toBe(
      examples.eventos_hasta_el_corte - examples.duplicados_ignorados,
    );
  }, 120_000);

  describe('día completo, reinicio y reprocesamiento', () => {
    let url: string;
    let summary: StreamProcessingSummary;
    let afterFirstRun: Awaited<ReturnType<typeof businessState>>;
    let auditAfterFirstRun: { count: number; lastSequence: bigint };

    beforeAll(async () => {
      let client: PrismaClient;
      ({ client, url } = await fresh());
      summary = await run(new PrismaUnitOfWork(client), lines);
      afterFirstRun = await businessState(client);
      const last = await client.auditEntry.findFirst({ orderBy: { sequence: 'desc' } });
      auditAfterFirstRun = {
        count: await client.auditEntry.count(),
        lastSequence: last?.sequence ?? BigInt(0),
      };
      await client.$disconnect();
    }, 120_000);

    it('debe procesar todos los eventos con los mismos resultados que la referencia en memoria', () => {
      expect(summary.aborted).toBeNull();
      expect(summary.received).toBe(lines.length);
      expect(summary.duplicates).toBe(lines.length - distinctIds(lines));
      expect(summary).toMatchObject({ rejectedStructural: 0, conflicts: 0 });
      expect(summary.rejectedEventIds).toEqual(expect.arrayContaining([...examples.rechazados]));
      expect(comparable(summary.results)).toEqual(comparable(reference.summary.results));
    });

    it('debe persistir un registro por event_id único y los mismos episodios que en memoria', () => {
      expect(afterFirstRun.processed).toHaveLength(distinctIds(lines));
      expect(afterFirstRun.episodes).toHaveLength(reference.uow.state.episodes.size);

      const persisted = afterFirstRun.episodes.map((row) => fromEpisodeRow(row).toSnapshot());
      const inMemory = [...reference.uow.state.episodes.values()].sort((a, b) =>
        a.patientId.localeCompare(b.patientId),
      );
      expect(comparable(persisted)).toEqual(comparable(inMemory));
    });

    it('debe auditar en la misma transacción cada evento procesado', () => {
      expect(auditAfterFirstRun.count).toBe(lines.length);
    });

    it('tras desconectar y reconectar, reprocesar no debe producir efectos de negocio', async () => {
      const restarted = newClient(url);
      clients.push(restarted);

      const again = await run(new PrismaUnitOfWork(restarted), lines);

      expect(again.aborted).toBeNull();
      expect(again.duplicates).toBe(lines.length);
      expect(again.accepted + again.rejectedState + again.conflicts).toBe(0);
      // Mismos registros originales, episodios, estados y versiones.
      expect(await businessState(restarted)).toEqual(afterFirstRun);

      // La auditoría sí crece, pero solo con entradas de duplicado ignorado.
      const newEntries = await restarted.auditEntry.groupBy({
        by: ['kind'],
        where: { sequence: { gt: auditAfterFirstRun.lastSequence } },
        _count: { _all: true },
      });
      expect(newEntries).toEqual([
        { kind: 'EVENT_DUPLICATE_IGNORED', _count: { _all: lines.length } },
      ]);
    }, 120_000);
  });
}

if (officialAvailable) {
  describeWithDatabase(SUITE, suite);
} else {
  describe.skip(SUITE, () => suite(() => ''));
}
