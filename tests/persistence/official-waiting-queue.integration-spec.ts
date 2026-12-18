import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import {
  parseAcceptanceExamples,
  parseEmergencyEventLine,
  type AcceptanceExamples,
  type ExpectedQueueItem,
} from '@vitalflow/shared';
import {
  EvaluateEscalationsUseCase,
  type EscalationEvaluationSummary,
} from '../../apps/api/src/application/escalation/evaluate-escalations.use-case';
import { IngestEventStreamUseCase } from '../../apps/api/src/application/events/ingest-event-stream.use-case';
import { ProcessEmergencyEventUseCase } from '../../apps/api/src/application/events/process-emergency-event.use-case';
import {
  GetWaitingQueueUseCase,
  type ExternalQueueItem,
  toExternalQueueItem,
} from '../../apps/api/src/application/queue/get-waiting-queue.use-case';
import { EscalationPolicy } from '../../apps/api/src/domain/policies/escalation-policy';
import type { WaitingQueue } from '../../apps/api/src/domain/queue/waiting-queue';
import { ClinicalTime } from '../../apps/api/src/domain/value-objects/clinical-time';
import { ManualClock } from '../../apps/api/src/infrastructure/clock/manual-clock';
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
 * Contraste de la cola (VF-006) con escalamientos (VF-007) contra los ejemplos oficiales, sobre
 * PostgreSQL real.
 *
 * En cada corte: se procesan los eventos hasta el corte con el motor existente, se evalúan los
 * escalamientos en el corte (un único instante, objetivos desde `tiempos_objetivo.json`) y se
 * proyecta la cola en ese mismo instante. Las expectativas oficiales **no** se usan como entrada:
 * solo se comparan con el resultado (orden, categoría efectiva, marca de escalamiento y motivo).
 * Se omite si faltan los archivos oficiales o la base de datos.
 */
const OFFICIAL_DIR =
  process.env['VITALFLOW_OFFICIAL_DATA_DIR'] ?? resolve(__dirname, '..', '..', 'data', 'official');
const EVENTS_FILE = resolve(OFFICIAL_DIR, 'eventos.jsonl');
const EXAMPLES_FILE = resolve(OFFICIAL_DIR, 'ejemplos_aceptacion.json');
const TARGETS_FILE = resolve(OFFICIAL_DIR, 'tiempos_objetivo.json');
const officialAvailable = [EVENTS_FILE, EXAMPLES_FILE, TARGETS_FILE].every((f) => existsSync(f));
const SUITE = 'Cola con escalamientos contra los ejemplos oficiales (local, VF-006/VF-007)';

/** Orden relativo de `ids` dentro de `queue` (posición creciente). */
const relativeOrder = (queue: readonly ExternalQueueItem[], ids: ReadonlySet<string>) =>
  queue.filter((item) => ids.has(item.paciente_id)).map((item) => item.paciente_id);

/** Forma externa de un ítem esperado (sin `motivo`, que se contrasta con la evidencia). */
const shapeOf = ({ paciente_id, categoria_efectiva, escalada }: ExpectedQueueItem) => ({
  paciente_id,
  categoria_efectiva,
  escalada,
});

interface CutoffResult {
  readonly client: PrismaClient;
  readonly escalations: EscalationEvaluationSummary;
  readonly queue: WaitingQueue;
  readonly reevaluate: () => Promise<EscalationEvaluationSummary>;
}

function suite(baseUrl: () => string): void {
  let examples: AcceptanceExamples;
  let lines: string[];
  const schemas: string[] = [];
  const clients: PrismaClient[] = [];

  /** Procesa hasta `cutoff` en una base nueva, evalúa escalamientos y proyecta la cola en `cutoff`. */
  async function atCutoff(cutoff: string): Promise<CutoffResult> {
    const { schema, url } = await createMigratedSchema(baseUrl());
    schemas.push(schema);
    const client = newClient(url);
    clients.push(client);
    const clock = new ManualClock(ClinicalTime.parse(cutoff));
    const upToCutoff = lines.filter((l) => {
      const parsed = parseEmergencyEventLine(l);
      return !parsed.ok || parsed.value.fecha_hora <= cutoff;
    });
    const uow = new PrismaUnitOfWork(client);
    const summary = await new IngestEventStreamUseCase(
      new ProcessEmergencyEventUseCase(uow, clock),
    ).execute(upToCutoff);
    expect(summary.aborted).toBeNull();

    const targets = loadTargetTimePolicy(TARGETS_FILE);
    const reader = new PrismaWaitingEpisodesReader(client);
    const evaluate = new EvaluateEscalationsUseCase(
      uow,
      reader,
      clock,
      new EscalationPolicy(targets),
    );
    const escalations = await evaluate.execute();
    const queue = await new GetWaitingQueueUseCase(reader, clock, targets).execute();
    return { client, escalations, queue, reevaluate: () => evaluate.execute() };
  }

  const escalatedAudit = (client: PrismaClient) =>
    client.auditEntry.findMany({
      where: { kind: 'CATEGORY_ESCALATED' },
      orderBy: { sequence: 'asc' },
    });

  beforeAll(() => {
    const parsed = parseAcceptanceExamples(JSON.parse(readFileSync(EXAMPLES_FILE, 'utf8')));
    if (!parsed.ok) {
      throw new Error('ejemplos_aceptacion.json no cumple la forma esperada');
    }
    examples = parsed.value;
    lines = readFileSync(EVENTS_FILE, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim() !== '');
  });

  afterAll(async () => {
    await Promise.all(clients.map((c) => c.$disconnect()));
    for (const schema of schemas) {
      await dropTestSchema(baseUrl(), schema);
    }
  });

  describe('cola completa del día al corte (EJ5)', () => {
    let expected: readonly ExpectedQueueItem[];
    let result: CutoffResult;
    let projected: ExternalQueueItem[];

    beforeAll(async () => {
      expected = examples.dia_completo.cola_esperada;
      result = await atCutoff(examples.dia_completo.corte);
      projected = result.queue.entries.map(toExternalQueueItem);
    }, 120_000);

    it('debe coincidir exactamente: orden, categoría efectiva y marca de escalamiento', () => {
      expect(projected).toEqual(expected.map(shapeOf));
    });

    it('cada escalado tiene evidencia coherente con la regla (espera > 2 × objetivo original)', () => {
      const { queue, escalations } = result;
      const escalatedEntries = queue.entries.filter((e) => e.escalated);
      expect(escalatedEntries.map((e) => e.patientId).sort()).toEqual(
        escalations.escalated.map((e) => e.patientId).sort(),
      );
      for (const entry of escalatedEntries) {
        const record = entry.escalation;
        expect(record).not.toBeNull();
        if (record === null) {
          continue;
        }
        expect(record.fromCategory.equals(entry.originalCategory)).toBe(true);
        expect(record.toCategory.value).toBe(entry.originalCategory.value - 1);
        expect(record.escalatedAt.equals(queue.evaluatedAt)).toBe(true);
        expect(record.thresholdMinutes).toBe(2 * entry.targetMinutes);
        expect(record.waitingMinutes).toBe(entry.waitingMinutes);
        expect(record.waitingMinutes).toBeGreaterThan(record.thresholdMinutes);
        expect(record.reason).toBe(
          `escalada de ${record.fromCategory.label} a ${record.toCategory.label}: espera ${record.waitingMinutes} min > 2 x ${entry.targetMinutes} min`,
        );
      }
    });

    it('si el ejemplo trae motivo, coincide con el motivo registrado', () => {
      for (const item of expected.filter((i) => typeof i.motivo === 'string')) {
        const entry = result.queue.entries.find((e) => e.patientId === item.paciente_id);
        expect(entry?.escalation?.reason).toBe(item.motivo);
      }
    });

    it('persiste un registro de auditoría por escalamiento, junto al episodio', async () => {
      const audit = await escalatedAudit(result.client);
      expect(audit.map((a) => a.patientId)).toEqual(
        result.escalations.escalated.map((e) => e.patientId),
      );
      expect(audit.map((a) => a.reason)).toEqual(
        result.escalations.escalated.map((e) => e.record.reason),
      );
    });

    it('una nueva evaluación en el mismo corte no vuelve a escalar ni audita', async () => {
      const before = (await escalatedAudit(result.client)).length;
      const again = await result.reevaluate();
      expect(again.escalated).toEqual([]);
      expect(await escalatedAudit(result.client)).toHaveLength(before);
    });

    it('debe medir esperas desde el triage con los objetivos del archivo oficial', () => {
      const { queue } = result;
      for (const entry of queue.entries) {
        expect(entry.waitingMinutes).toBe(queue.evaluatedAt.minutesSince(entry.triagedAt));
        expect(entry.targetExceeded).toBe(entry.waitingMinutes > entry.targetMinutes);
      }
    });
  });

  describe('pacientes seleccionados del criterio de las 11:05 (EJ1)', () => {
    let expected: readonly ExpectedQueueItem[];
    let result: CutoffResult;
    let projected: ExternalQueueItem[];

    beforeAll(async () => {
      expected = examples.criterios_1_y_2.cola_esperada;
      result = await atCutoff(examples.criterios_1_y_2.corte);
      projected = result.queue.entries.map(toExternalQueueItem);
    }, 120_000);

    it('debe coincidir en orden relativo, categoría efectiva y marca de escalamiento', () => {
      const ids = new Set(expected.map((i) => i.paciente_id));
      expect(relativeOrder(projected, ids)).toEqual(expected.map((i) => i.paciente_id));
      expect(projected.filter((p) => ids.has(p.paciente_id))).toEqual(expected.map(shapeOf));
    });

    it('debe coincidir el motivo de cada seleccionado escalado con la evidencia registrada', () => {
      const withReason = expected.filter((i) => i.escalada);
      expect(withReason.length).toBeGreaterThan(0);
      for (const item of withReason) {
        const entry = result.queue.entries.find((e) => e.patientId === item.paciente_id);
        expect(entry?.escalation?.reason).toBe(item.motivo);
      }
    });
  });
}

if (officialAvailable) {
  describeWithDatabase(SUITE, suite);
} else {
  describe.skip(SUITE, () => suite(() => ''));
}
