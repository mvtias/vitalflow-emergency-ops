import type { PrismaClient } from '@prisma/client';
import type { TargetTimesConfig } from '@vitalflow/shared';
import {
  generateSyntheticFullDayStream,
  runReplayBenchmark,
} from '../../apps/api/src/application/replay/replay-benchmark';
import { EscalationPolicy } from '../../apps/api/src/domain/policies/escalation-policy';
import { TargetTimePolicy } from '../../apps/api/src/domain/policies/target-time-policy';
import { InMemoryUnitOfWork } from '../../apps/api/src/infrastructure/persistence/in-memory/in-memory-unit-of-work';
import { InMemoryWaitingEpisodesReader } from '../../apps/api/src/infrastructure/persistence/in-memory/in-memory-waiting-episodes.reader';
import { PrismaUnitOfWork } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-unit-of-work';
import { PrismaWaitingEpisodesReader } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-waiting-episodes.reader';
import {
  createMigratedSchema,
  describeWithDatabase,
  dropTestSchema,
  newClient,
} from '../persistence/test-database';

const targets = TargetTimePolicy.fromConfig({
  unidad: 'minutos',
  objetivo: { C1: 0, C2: 15, C3: 45, C4: 90, C5: 180 },
} as TargetTimesConfig);

/**
 * Verificación de rendimiento del replay de un día completo sintético (VF-017).
 * Corre en memoria sin dependencias externas y opcionalmente sobre PostgreSQL real aislado.
 */
describe('Benchmark de replay de día completo en memoria (VF-017)', () => {
  it('ejecuta un día completo sintético (~340 eventos) en memoria dentro de presupuesto holgado', async () => {
    const lines = generateSyntheticFullDayStream(100);
    const summary = await runReplayBenchmark({
      datasetLabel: 'synthetic-100p',
      lines,
      warmupIterations: 1,
      measuredIterations: 5,
      createDependencies: () => {
        const uow = new InMemoryUnitOfWork();
        return {
          unitOfWork: uow,
          reader: new InMemoryWaitingEpisodesReader(uow),
          targets,
          escalationPolicy: new EscalationPolicy(targets),
        };
      },
    });

    expect(summary.eventLines).toBe(lines.length);
    expect(summary.measuredIterations).toBe(5);
    expect(summary.lastIngestion.received).toBe(lines.length);
    expect(summary.lastIngestion.duplicates).toBe(10);
    expect(summary.lastIngestion.rejectedState).toBe(1);
    expect(summary.lastIngestion.operationalSkips).toBe(0);
    expect(summary.eventsPerSecond).toBeGreaterThan(100);
    // Presupuesto holgado anti-flake para CI compartido (típico < 50 ms en memoria).
    expect(summary.p95Ms).toBeLessThan(5_000);
  });
});

describeWithDatabase('Benchmark de replay sobre PostgreSQL real (VF-017)', (baseUrl) => {
  let schema: string;
  let client: PrismaClient;

  beforeAll(async () => {
    const created = await createMigratedSchema(baseUrl());
    schema = created.schema;
    client = newClient(created.url);
  }, 60_000);

  afterAll(async () => {
    await client.$disconnect();
    await dropTestSchema(baseUrl(), schema);
  }, 60_000);

  it('ejecuta un stream sintético sobre PostgreSQL real en esquema aislado', async () => {
    const lines = generateSyntheticFullDayStream(30);
    const summary = await runReplayBenchmark({
      datasetLabel: 'synthetic-30p-postgres',
      lines,
      warmupIterations: 1,
      measuredIterations: 2,
      createDependencies: async () => {
        await client.$executeRawUnsafe(
          'TRUNCATE TABLE "saturation_alerts", "audit_entries", "patient_episodes", "processed_events" RESTART IDENTITY',
        );
        return {
          unitOfWork: new PrismaUnitOfWork(client),
          reader: new PrismaWaitingEpisodesReader(client),
          targets,
          escalationPolicy: new EscalationPolicy(targets),
        };
      },
    });

    expect(summary.eventLines).toBe(lines.length);
    expect(summary.lastIngestion.received).toBe(lines.length);
    expect(summary.lastIngestion.rejectedState).toBe(1);
    expect(summary.eventsPerSecond).toBeGreaterThan(5);
    // Presupuesto holgado para CI con PostgreSQL en contenedor.
    expect(summary.p95Ms).toBeLessThan(30_000);
  }, 120_000);
});
