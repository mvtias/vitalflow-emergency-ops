import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { OperationalRules } from '../../apps/api/src/application/alerts/operational-rules';
import {
  IngestEventStreamUseCase,
  type StreamProcessingSummary,
} from '../../apps/api/src/application/events/ingest-event-stream.use-case';
import { ProcessEmergencyEventUseCase } from '../../apps/api/src/application/events/process-emergency-event.use-case';
import type { UnitOfWork } from '../../apps/api/src/application/ports/unit-of-work.port';
import {
  RetryingUnitOfWork,
  type RetryNotice,
} from '../../apps/api/src/application/transactions/retrying-unit-of-work';
import { EscalationPolicy } from '../../apps/api/src/domain/policies/escalation-policy';
import type { TargetTimePolicy } from '../../apps/api/src/domain/policies/target-time-policy';
import { ClinicalTime } from '../../apps/api/src/domain/value-objects/clinical-time';
import { ManualClock } from '../../apps/api/src/infrastructure/clock/manual-clock';
import { loadTargetTimePolicy } from '../../apps/api/src/infrastructure/config/target-times.loader';
import { PrismaUnitOfWork } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-unit-of-work';
import { isTransientPersistenceFailure } from '../../apps/api/src/infrastructure/persistence/prisma/transient-failure';
import {
  createMigratedSchema,
  describeWithDatabase,
  dropTestSchema,
  newClient,
} from './test-database';

/**
 * Dos procesos (dos clientes con su propio pool) ingieren **el mismo** stream oficial completo en
 * paralelo sobre la misma base, con reglas operacionales y reintentos (VF-011). El resultado de
 * negocio debe ser idéntico al de un solo motor secuencial: ninguna actualización perdida, cada
 * evento con un único efecto, mismos escalamientos y mismas alertas. El dataset solo es entrada;
 * se compara contra la ejecución de referencia, no contra valores copiados. Se omite si faltan los
 * archivos oficiales o la base de datos.
 */
const OFFICIAL_DIR =
  process.env['VITALFLOW_OFFICIAL_DATA_DIR'] ?? resolve(__dirname, '..', '..', 'data', 'official');
const EVENTS_FILE = resolve(OFFICIAL_DIR, 'eventos.jsonl');
const TARGETS_FILE = resolve(OFFICIAL_DIR, 'tiempos_objetivo.json');
const officialAvailable = [EVENTS_FILE, TARGETS_FILE].every((f) => existsSync(f));
const SUITE = 'Ingestión concurrente del stream oficial (local, VF-011)';
// La hora del reloj solo se usa para la auditoría; es la misma en ambas ejecuciones.
const CLOCK = new ManualClock(ClinicalTime.parse('2030-01-15T23:59'));

function suite(baseUrl: () => string): void {
  let lines: string[];
  let targets: TargetTimePolicy;
  const schemas: string[] = [];
  const clients: PrismaClient[] = [];

  async function freshSchema(): Promise<string> {
    const { schema, url } = await createMigratedSchema(baseUrl());
    schemas.push(schema);
    return url;
  }
  function client(url: string): PrismaClient {
    const c = newClient(url);
    clients.push(c);
    return c;
  }
  function ingest(uow: UnitOfWork): Promise<StreamProcessingSummary> {
    const engine = new ProcessEmergencyEventUseCase(
      uow,
      CLOCK,
      new OperationalRules(new EscalationPolicy(targets)),
    );
    return new IngestEventStreamUseCase(engine).execute(lines);
  }

  /** Estado de negocio persistido, en forma comparable. */
  async function businessState(c: PrismaClient) {
    const episodes = await c.patientEpisode.findMany({ orderBy: { patientId: 'asc' } });
    const processed = await c.processedEvent.findMany({ orderBy: { eventId: 'asc' } });
    const alerts = await c.saturationAlert.findMany({ orderBy: { at: 'asc' } });
    const audit = await c.auditEntry.findMany({ orderBy: { sequence: 'asc' } });
    return {
      episodes,
      processed,
      alerts: alerts.map(({ sequence: _sequence, ...alert }) => alert),
      // Las re-entregas dejan EVENT_DUPLICATE_IGNORED (Q21); el resto es el efecto de negocio.
      businessAudit: audit
        .filter((entry) => entry.kind !== 'EVENT_DUPLICATE_IGNORED')
        .map(({ kind, at, patientId, eventId, reason, details }) =>
          JSON.stringify({ kind, at, patientId, eventId, reason, details }),
        )
        .sort(),
      duplicateAudit: audit.filter((entry) => entry.kind === 'EVENT_DUPLICATE_IGNORED').length,
    };
  }

  beforeAll(() => {
    lines = readFileSync(EVENTS_FILE, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim() !== '');
    targets = loadTargetTimePolicy(TARGETS_FILE);
  });

  afterAll(async () => {
    await Promise.all(clients.map((c) => c.$disconnect()));
    for (const schema of schemas) {
      await dropTestSchema(baseUrl(), schema);
    }
  });

  it('dos motores en paralelo producen el mismo estado que uno secuencial', async () => {
    const referenceClient = client(await freshSchema());
    const reference = await ingest(new PrismaUnitOfWork(referenceClient));
    expect(reference.aborted).toBeNull();
    const expected = await businessState(referenceClient);

    const url = await freshSchema();
    const notices: RetryNotice[] = [];
    const retrying = (c: PrismaClient) =>
      new RetryingUnitOfWork(new PrismaUnitOfWork(c), isTransientPersistenceFailure, {
        onRetry: (notice) => notices.push(notice),
      });
    const [first, second] = await Promise.all([
      ingest(retrying(client(url))),
      ingest(retrying(client(url))),
    ]);
    expect(first.aborted).toBeNull();
    expect(second.aborted).toBeNull();

    const actual = await businessState(client(url));
    expect(actual.episodes).toEqual(expected.episodes);
    expect(actual.processed).toEqual(expected.processed);
    expect(actual.alerts).toEqual(expected.alerts);
    expect(actual.businessAudit).toEqual(expected.businessAudit);
    // Cada línea la procesa primero uno de los dos motores; el otro la ve como duplicada.
    expect(actual.duplicateAudit).toBe(expected.duplicateAudit + lines.length);
    expect(notices.every((n) => isTransientPersistenceFailure(n.error))).toBe(true);

    const outcomes = [...first.results, ...second.results].map((r) => r.result.outcome);
    const referenceOutcomes = reference.results.map((r) => r.result.outcome);
    const count = (list: readonly string[], outcome: string) =>
      list.filter((o) => o === outcome).length;
    for (const outcome of ['ACCEPTED', 'REJECTED_STATE', 'REJECTED_STRUCTURAL', 'CONFLICT']) {
      expect(count(outcomes, outcome)).toBe(count(referenceOutcomes, outcome));
    }
  }, 300_000);
}

if (officialAvailable) {
  describeWithDatabase(SUITE, suite);
} else {
  describe.skip(SUITE, () => suite(() => ''));
}
