import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import {
  parseAcceptanceExamples,
  parseEmergencyEventLine,
  type AcceptanceExamples,
} from '@vitalflow/shared';
import { OperationalRules } from '../../apps/api/src/application/alerts/operational-rules';
import { AuditTrailQueries } from '../../apps/api/src/application/audit/audit-trail.queries';
import { EvaluateEscalationsUseCase } from '../../apps/api/src/application/escalation/evaluate-escalations.use-case';
import { IngestEventStreamUseCase } from '../../apps/api/src/application/events/ingest-event-stream.use-case';
import { ProcessEmergencyEventUseCase } from '../../apps/api/src/application/events/process-emergency-event.use-case';
import { EscalationPolicy } from '../../apps/api/src/domain/policies/escalation-policy';
import { ClinicalTime } from '../../apps/api/src/domain/value-objects/clinical-time';
import { patientId } from '../../apps/api/src/domain/value-objects/identifiers';
import { ManualClock } from '../../apps/api/src/infrastructure/clock/manual-clock';
import { loadTargetTimePolicy } from '../../apps/api/src/infrastructure/config/target-times.loader';
import { PrismaAuditTrailReader } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-audit-trail.reader';
import { PrismaUnitOfWork } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-unit-of-work';
import { PrismaWaitingEpisodesReader } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-waiting-episodes.reader';
import {
  createMigratedSchema,
  describeWithDatabase,
  dropTestSchema,
  newClient,
} from './test-database';

/**
 * Explicación de escalamientos oficiales desde la bitácora (VF-012): tras procesar los eventos
 * hasta el corte de criterios 1 y 2 con el motor completo y evaluar en el corte, cada paciente
 * escalado de la expectativa oficial se explica con la evidencia registrada al decidir, y la
 * bitácora coincide con el estado persistido de cada episodio escalado. Las expectativas solo se
 * comparan. Se omite si faltan los archivos oficiales o la base de datos.
 */
const OFFICIAL_DIR =
  process.env['VITALFLOW_OFFICIAL_DATA_DIR'] ?? resolve(__dirname, '..', '..', 'data', 'official');
const EVENTS_FILE = resolve(OFFICIAL_DIR, 'eventos.jsonl');
const EXAMPLES_FILE = resolve(OFFICIAL_DIR, 'ejemplos_aceptacion.json');
const TARGETS_FILE = resolve(OFFICIAL_DIR, 'tiempos_objetivo.json');
const officialAvailable = [EVENTS_FILE, EXAMPLES_FILE, TARGETS_FILE].every((f) => existsSync(f));
const SUITE = 'Explicación de escalamientos oficiales desde la bitácora (local, VF-012)';

function suite(baseUrl: () => string): void {
  let examples: AcceptanceExamples;
  let schema: string;
  let client: PrismaClient;

  beforeAll(async () => {
    const parsed = parseAcceptanceExamples(JSON.parse(readFileSync(EXAMPLES_FILE, 'utf8')));
    if (!parsed.ok) {
      throw new Error('ejemplos_aceptacion.json no cumple la forma esperada');
    }
    examples = parsed.value;
    const cutoff = examples.criterios_1_y_2.corte;
    const lines = readFileSync(EVENTS_FILE, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim() !== '')
      .filter((l) => {
        const event = parseEmergencyEventLine(l);
        return !event.ok || event.value.fecha_hora <= cutoff;
      });
    const targets = loadTargetTimePolicy(TARGETS_FILE);
    const policy = new EscalationPolicy(targets);
    const clock = new ManualClock(ClinicalTime.parse(cutoff));

    let url: string;
    ({ schema, url } = await createMigratedSchema(baseUrl()));
    client = newClient(url);
    const uow = new PrismaUnitOfWork(client);
    const summary = await new IngestEventStreamUseCase(
      new ProcessEmergencyEventUseCase(uow, clock, new OperationalRules(policy)),
    ).execute(lines);
    expect(summary.aborted).toBeNull();
    await new EvaluateEscalationsUseCase(
      uow,
      new PrismaWaitingEpisodesReader(client),
      clock,
      policy,
    ).execute();
  }, 180_000);

  afterAll(async () => {
    await client?.$disconnect();
    if (schema !== undefined) {
      await dropTestSchema(baseUrl(), schema);
    }
  });

  it('cada escalamiento esperado se explica con su motivo oficial y su evidencia', async () => {
    const queries = new AuditTrailQueries(new PrismaAuditTrailReader(client));
    const escalated = examples.criterios_1_y_2.cola_esperada.filter((item) => item.escalada);
    expect(escalated.length).toBeGreaterThan(0);

    for (const item of escalated) {
      const explanation = await queries.explainPatient(patientId(item.paciente_id));
      expect(explanation.escalation).not.toBeNull();
      expect(explanation.escalation?.toCategory).toBe(`C${String(item.categoria_efectiva)}`);
      expect(explanation.escalation?.waitingMinutes).toBeGreaterThan(
        explanation.escalation?.thresholdMinutes ?? Number.POSITIVE_INFINITY,
      );
      if (typeof item.motivo === 'string') {
        expect(explanation.escalation?.reason).toBe(item.motivo);
      }
      expect(explanation.timeline.at(-1)?.kind).toBe('CATEGORY_ESCALATED');
    }
  });

  it('la bitácora de escalamientos coincide con el estado persistido de cada episodio', async () => {
    const explained = await new AuditTrailQueries(new PrismaAuditTrailReader(client)).escalations();
    const rows = await client.patientEpisode.findMany({
      where: { escalatedAt: { not: null } },
      orderBy: { patientId: 'asc' },
    });
    expect(explained.length).toBe(rows.length);
    for (const row of rows) {
      const entry = explained.find((e) => e.patientId === row.patientId);
      expect(entry).toMatchObject({
        reason: row.escalationReason,
        waitingMinutes: row.escalationWaitingMinutes,
        thresholdMinutes: row.escalationThresholdMinutes,
        fromCategory: `C${String(row.escalationFromCategory)}`,
        toCategory: `C${String(row.escalationToCategory)}`,
      });
    }
  });
}

if (officialAvailable) {
  describeWithDatabase(SUITE, suite);
} else {
  describe.skip(SUITE, () => suite(() => ''));
}
