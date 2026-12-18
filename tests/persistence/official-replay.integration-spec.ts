import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { parseAcceptanceExamples, type AcceptanceExamples } from '@vitalflow/shared';
import {
  compareReplay,
  goldenCasesFromAcceptanceExamples,
} from '../../apps/api/src/application/replay/golden-comparison';
import {
  ReplayToCutoffUseCase,
  type ReplayMode,
  type ReplayReport,
  type ReplayTarget,
} from '../../apps/api/src/application/replay/replay-to-cutoff.use-case';
import { EscalationPolicy } from '../../apps/api/src/domain/policies/escalation-policy';
import type { TargetTimePolicy } from '../../apps/api/src/domain/policies/target-time-policy';
import { loadTargetTimePolicy } from '../../apps/api/src/infrastructure/config/target-times.loader';
import { PrismaUnitOfWork } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-unit-of-work';
import { PrismaWaitingEpisodesReader } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-waiting-episodes.reader';
import {
  createMigratedSchema,
  describeWithDatabase,
  dropTestSchema,
  newClient,
} from './test-database';

/**
 * Replay determinista contra los ejemplos oficiales (VF-013), sobre PostgreSQL real. Los casos
 * golden se construyen en tiempo de ejecución desde `ejemplos_aceptacion.json` local; las
 * expectativas solo se comparan. Se omite si faltan los archivos oficiales o la base de datos.
 */
const OFFICIAL_DIR =
  process.env['VITALFLOW_OFFICIAL_DATA_DIR'] ?? resolve(__dirname, '..', '..', 'data', 'official');
const EVENTS_FILE = resolve(OFFICIAL_DIR, 'eventos.jsonl');
const EXAMPLES_FILE = resolve(OFFICIAL_DIR, 'ejemplos_aceptacion.json');
const TARGETS_FILE = resolve(OFFICIAL_DIR, 'tiempos_objetivo.json');
const officialAvailable = [EVENTS_FILE, EXAMPLES_FILE, TARGETS_FILE].every((f) => existsSync(f));
const SUITE = 'Replay determinista contra los ejemplos oficiales (local, VF-013)';

/** Forma serializable y estable de un informe, para comparar dos replays. */
function stable(report: ReplayReport) {
  return JSON.stringify({
    mode: report.mode,
    evaluatedAt: report.evaluatedAt.toString(),
    ingestion: report.ingestion,
    escalatedAtEvaluation: report.escalatedAtEvaluation,
    queue: report.queue.entries.map((e) => ({
      position: e.position,
      patientId: e.patientId,
      effectiveCategory: e.effectiveCategory.value,
      escalated: e.escalated,
      reason: e.escalation?.reason ?? null,
      waitingMinutes: e.waitingMinutes,
      targetExceeded: e.targetExceeded,
    })),
    alerts: report.alerts.map((a) => ({
      at: a.at.toString(),
      waitingCount: a.waitingCount,
      patientIds: a.patientIds,
      reason: a.reason,
    })),
  });
}

function suite(baseUrl: () => string): void {
  let examples: AcceptanceExamples;
  let lines: string[];
  let targets: TargetTimePolicy;
  const schemas: string[] = [];
  const clients: PrismaClient[] = [];

  /** Cada replay parte de un esquema vacío y recién migrado. */
  async function replay(target: ReplayTarget, mode: ReplayMode = 'RECEPTION') {
    const { schema, url } = await createMigratedSchema(baseUrl());
    schemas.push(schema);
    const client = newClient(url);
    clients.push(client);
    return new ReplayToCutoffUseCase({
      unitOfWork: new PrismaUnitOfWork(client),
      reader: new PrismaWaitingEpisodesReader(client),
      targets,
      escalationPolicy: new EscalationPolicy(targets),
    }).execute(lines, target, mode);
  }

  beforeAll(() => {
    const parsed = parseAcceptanceExamples(JSON.parse(readFileSync(EXAMPLES_FILE, 'utf8')));
    if (!parsed.ok) {
      throw new Error('ejemplos_aceptacion.json no cumple la forma esperada');
    }
    examples = parsed.value;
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

  it.each<ReplayMode>(['RECEPTION', 'CHRONOLOGICAL'])(
    'cada caso golden oficial coincide sin diferencias (modo %s)',
    async (mode) => {
      const cases = goldenCasesFromAcceptanceExamples(examples);
      expect(cases).toHaveLength(3);
      for (const golden of cases) {
        const report = await replay(golden.target, mode);
        expect(report.mode).toBe(mode);
        expect({
          case: golden.name,
          differences: compareReplay(report, golden.expectation),
        }).toEqual({ case: golden.name, differences: [] });
        expect(report.ingestion.operationalSkips).toBe(0);
      }
    },
    300_000,
  );

  it('el mismo stream, corte y modo producen informes idénticos (determinismo)', async () => {
    const [golden] = goldenCasesFromAcceptanceExamples(examples).filter((c) =>
      c.name.startsWith('dia_completo (corte)'),
    );
    const first = await replay(golden!.target);
    const second = await replay(golden!.target);
    expect(stable(second)).toBe(stable(first));
  }, 300_000);
}

if (officialAvailable) {
  describeWithDatabase(SUITE, suite);
} else {
  describe.skip(SUITE, () => suite(() => ''));
}
