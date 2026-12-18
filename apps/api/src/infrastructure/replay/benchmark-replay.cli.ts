import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';
import type { TargetTimesConfig } from '@vitalflow/shared';
import {
  generateSyntheticFullDayStream,
  runReplayBenchmark,
} from '../../application/replay/replay-benchmark';
import type { ReplayMode } from '../../application/replay/replay-to-cutoff.use-case';
import { EscalationPolicy } from '../../domain/policies/escalation-policy';
import { TargetTimePolicy } from '../../domain/policies/target-time-policy';
import { loadTargetTimePolicy } from '../config/target-times.loader';
import { InMemoryUnitOfWork } from '../persistence/in-memory/in-memory-unit-of-work';
import { InMemoryWaitingEpisodesReader } from '../persistence/in-memory/in-memory-waiting-episodes.reader';
import { PrismaUnitOfWork } from '../persistence/prisma/prisma-unit-of-work';
import { PrismaWaitingEpisodesReader } from '../persistence/prisma/prisma-waiting-episodes.reader';

export interface BenchmarkCliOptions {
  readonly dataset: 'synthetic' | 'official';
  readonly storage: 'memory' | 'postgres';
  readonly mode: ReplayMode;
  readonly iterations: number;
  readonly warmup: number;
  readonly patients: number;
}

const SYNTHETIC_TARGETS: TargetTimesConfig = {
  unidad: 'minutos',
  objetivo: { C1: 0, C2: 15, C3: 45, C4: 90, C5: 180 },
};

const BENCH_SCHEMA_PATTERN = /^vf_bench_[a-z0-9]+$/;

export function parseBenchmarkCliArgs(argv: readonly string[]): BenchmarkCliOptions {
  const get = (flag: string): string | undefined =>
    argv.find((arg) => arg.startsWith(`${flag}=`))?.slice(flag.length + 1);

  const rawDataset = get('--dataset') ?? 'synthetic';
  const dataset = rawDataset === 'official' ? 'official' : 'synthetic';
  const rawStorage = get('--storage') ?? 'memory';
  const storage = rawStorage === 'postgres' ? 'postgres' : 'memory';
  const rawMode = get('--mode') ?? 'RECEPTION';
  const mode: ReplayMode = rawMode === 'CHRONOLOGICAL' ? 'CHRONOLOGICAL' : 'RECEPTION';
  const iterations = Number(get('--iterations') ?? (storage === 'postgres' ? '3' : '10'));
  const warmup = Number(get('--warmup') ?? (storage === 'postgres' ? '1' : '2'));
  const patients = Number(get('--patients') ?? '100');

  return { dataset, storage, mode, iterations, warmup, patients };
}

export function loadBenchmarkDataset(options: BenchmarkCliOptions): {
  readonly label: string;
  readonly lines: readonly string[];
  readonly targets: TargetTimePolicy;
} {
  if (options.dataset === 'official') {
    const dir =
      process.env['VITALFLOW_OFFICIAL_DATA_DIR'] ?? resolve(process.cwd(), 'data', 'official');
    const eventsPath = resolve(dir, 'eventos.jsonl');
    const targetsPath = resolve(dir, 'tiempos_objetivo.json');
    if (!existsSync(eventsPath) || !existsSync(targetsPath)) {
      throw new Error(
        `Dataset oficial no encontrado en ${dir}. Use --dataset=synthetic o configure VITALFLOW_OFFICIAL_DATA_DIR.`,
      );
    }
    const lines = readFileSync(eventsPath, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '');
    return {
      label: `official-local (${options.storage})`,
      lines,
      targets: loadTargetTimePolicy(targetsPath),
    };
  }

  return {
    label: `synthetic-${String(options.patients)}p (${options.storage})`,
    lines: generateSyntheticFullDayStream(options.patients),
    targets: TargetTimePolicy.fromConfig(SYNTHETIC_TARGETS),
  };
}

async function runWithPostgres(
  label: string,
  lines: readonly string[],
  targets: TargetTimePolicy,
  options: BenchmarkCliOptions,
): Promise<void> {
  const baseUrl = process.env['DATABASE_URL'];
  if (baseUrl === undefined || baseUrl === '') {
    throw new Error('DATABASE_URL es obligatoria cuando --storage=postgres.');
  }
  const schema = `vf_bench_${randomBytes(6).toString('hex')}`;
  if (!BENCH_SCHEMA_PATTERN.test(schema)) {
    throw new Error(`Nombre de esquema inválido: ${schema}`);
  }
  const schemaUrl = new URL(baseUrl);
  schemaUrl.searchParams.set('schema', schema);
  const url = schemaUrl.toString();

  const prismaCli = resolve(process.cwd(), 'node_modules', 'prisma', 'build', 'index.js');
  const schemaPath = resolve(process.cwd(), 'prisma', 'schema.prisma');
  execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy', '--schema', schemaPath], {
    env: { ...process.env, DATABASE_URL: url },
    encoding: 'utf8',
    stdio: 'pipe',
  });

  const client = new PrismaClient({ datasources: { db: { url } } });
  try {
    const summary = await runReplayBenchmark({
      datasetLabel: label,
      lines,
      mode: options.mode,
      warmupIterations: options.warmup,
      measuredIterations: options.iterations,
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
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } finally {
    await client.$disconnect();
    const admin = new PrismaClient({ datasources: { db: { url: baseUrl } } });
    try {
      await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await admin.$disconnect();
    }
  }
}

async function main(): Promise<void> {
  const options = parseBenchmarkCliArgs(process.argv.slice(2));
  const { label, lines, targets } = loadBenchmarkDataset(options);

  if (options.storage === 'postgres') {
    await runWithPostgres(label, lines, targets, options);
    return;
  }

  const summary = await runReplayBenchmark({
    datasetLabel: label,
    lines,
    mode: options.mode,
    warmupIterations: options.warmup,
    measuredIterations: options.iterations,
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

  // Emite únicamente estadísticas agregadas (sin payloads ni identificadores de pacientes).
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Error en benchmark de replay: ${message}\n`);
    process.exitCode = 1;
  });
}
