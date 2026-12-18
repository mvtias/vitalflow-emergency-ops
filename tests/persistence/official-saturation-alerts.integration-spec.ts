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
  ListSaturationAlertsUseCase,
  toExternalAlertTimestamp,
} from '../../apps/api/src/application/alerts/list-saturation-alerts.use-case';
import { OperationalRules } from '../../apps/api/src/application/alerts/operational-rules';
import { EvaluateEscalationsUseCase } from '../../apps/api/src/application/escalation/evaluate-escalations.use-case';
import { IngestEventStreamUseCase } from '../../apps/api/src/application/events/ingest-event-stream.use-case';
import { ProcessEmergencyEventUseCase } from '../../apps/api/src/application/events/process-emergency-event.use-case';
import {
  GetWaitingQueueUseCase,
  toExternalQueueItem,
} from '../../apps/api/src/application/queue/get-waiting-queue.use-case';
import { EscalationPolicy } from '../../apps/api/src/domain/policies/escalation-policy';
import type { TargetTimePolicy } from '../../apps/api/src/domain/policies/target-time-policy';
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
 * Contraste de las alertas de saturación (VF-008) con los ejemplos oficiales, sobre PostgreSQL real.
 *
 * Los eventos se procesan en orden de recepción con el motor completo: tras cada evento aceptado y
 * en su hora se aplican los escalamientos vigentes y la regla de saturación (Q3, Q28–Q31). Las
 * expectativas oficiales **no** se usan como entrada: solo se comparan. También se comprueba que el
 * mismo motor sigue reproduciendo las colas oficiales (EJ1, EJ5). Se omite si faltan los archivos
 * oficiales o la base de datos.
 */
const OFFICIAL_DIR =
  process.env['VITALFLOW_OFFICIAL_DATA_DIR'] ?? resolve(__dirname, '..', '..', 'data', 'official');
const EVENTS_FILE = resolve(OFFICIAL_DIR, 'eventos.jsonl');
const EXAMPLES_FILE = resolve(OFFICIAL_DIR, 'ejemplos_aceptacion.json');
const TARGETS_FILE = resolve(OFFICIAL_DIR, 'tiempos_objetivo.json');
const officialAvailable = [EVENTS_FILE, EXAMPLES_FILE, TARGETS_FILE].every((f) => existsSync(f));
const SUITE = 'Alertas de saturación contra los ejemplos oficiales (local, VF-008)';

const shapeOf = ({ paciente_id, categoria_efectiva, escalada }: ExpectedQueueItem) => ({
  paciente_id,
  categoria_efectiva,
  escalada,
});

function suite(baseUrl: () => string): void {
  let examples: AcceptanceExamples;
  let lines: string[];
  let targets: TargetTimePolicy;
  const schemas: string[] = [];
  const clients: PrismaClient[] = [];

  async function freshClient(): Promise<{ client: PrismaClient; url: string }> {
    const { schema, url } = await createMigratedSchema(baseUrl());
    schemas.push(schema);
    const client = newClient(url);
    clients.push(client);
    return { client, url };
  }

  /** Motor completo (eventos + reglas operacionales por evento) sobre PostgreSQL. */
  function ingestWithRules(client: PrismaClient, upTo: readonly string[]) {
    const engine = new ProcessEmergencyEventUseCase(
      new PrismaUnitOfWork(client),
      // La hora del reloj solo se usa para la auditoría de rechazos estructurales.
      new ManualClock(ClinicalTime.parse(examples.dia_completo.corte)),
      new OperationalRules(new EscalationPolicy(targets)),
    );
    return new IngestEventStreamUseCase(engine).execute(upTo);
  }

  const alertTimes = async (client: PrismaClient) =>
    (await new ListSaturationAlertsUseCase(new PrismaUnitOfWork(client)).execute()).map(
      toExternalAlertTimestamp,
    );

  const upToCutoff = (cutoff: string) =>
    lines.filter((l) => {
      const parsed = parseEmergencyEventLine(l);
      return !parsed.ok || parsed.value.fecha_hora <= cutoff;
    });

  /** Motor completo hasta el corte, escalamientos evaluados en el corte y cola en el corte. */
  async function queueAtCutoff(cutoff: string): Promise<WaitingQueue> {
    const { client } = await freshClient();
    expect((await ingestWithRules(client, upToCutoff(cutoff))).aborted).toBeNull();
    const clock = new ManualClock(ClinicalTime.parse(cutoff));
    const reader = new PrismaWaitingEpisodesReader(client);
    await new EvaluateEscalationsUseCase(
      new PrismaUnitOfWork(client),
      reader,
      clock,
      new EscalationPolicy(targets),
    ).execute();
    return new GetWaitingQueueUseCase(reader, clock, targets).execute();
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

  describe('día completo (EJ6)', () => {
    let client: PrismaClient;
    let url: string;

    beforeAll(async () => {
      ({ client, url } = await freshClient());
      expect((await ingestWithRules(client, lines)).aborted).toBeNull();
    }, 180_000);

    it('debe emitir exactamente las alertas oficiales, en el mismo orden', async () => {
      expect(examples.dia_completo.alertas_saturacion_a_lo_largo_del_dia.length).toBeGreaterThan(0);
      expect(await alertTimes(client)).toEqual(
        examples.dia_completo.alertas_saturacion_a_lo_largo_del_dia,
      );
    });

    it('cada alerta tiene evidencia coherente y una auditoría', async () => {
      const alerts = await new ListSaturationAlertsUseCase(new PrismaUnitOfWork(client)).execute();
      for (const [i, alert] of alerts.entries()) {
        expect(alert.waitingCount).toBeGreaterThanOrEqual(alert.threshold);
        expect(alert.patientIds).toHaveLength(alert.waitingCount);
        const previous = alerts[i - 1];
        if (previous !== undefined) {
          expect(alert.at.minutesSince(previous.at)).toBeGreaterThanOrEqual(alert.cooldownMinutes);
        }
      }
      expect(await client.auditEntry.count({ where: { kind: 'SATURATION_ALERT' } })).toBe(
        alerts.length,
      );
    });

    it('no omite evaluaciones: el archivo no tiene eventos tardíos', async () => {
      expect(
        await client.auditEntry.count({ where: { kind: 'OPERATIONAL_EVALUATION_SKIPPED' } }),
      ).toBe(0);
    });

    it('reprocesar el día completo tras reconectar no emite alertas nuevas', async () => {
      const before = await alertTimes(client);
      const reconnected = newClient(url);
      clients.push(reconnected);
      const summary = await ingestWithRules(reconnected, lines);
      expect(summary.aborted).toBeNull();
      expect(await alertTimes(reconnected)).toEqual(before);
    }, 180_000);
  });

  describe('coherencia del motor completo con las colas oficiales', () => {
    it('cola de las 12:00 (EJ5): orden, categoría efectiva y marca de escalamiento', async () => {
      const queue = await queueAtCutoff(examples.dia_completo.corte);
      expect(queue.entries.map(toExternalQueueItem)).toEqual(
        examples.dia_completo.cola_esperada.map(shapeOf),
      );
    }, 180_000);

    it('pacientes seleccionados de las 11:05 (EJ1), incluido el motivo', async () => {
      const queue = await queueAtCutoff(examples.criterios_1_y_2.corte);
      const expected = examples.criterios_1_y_2.cola_esperada;
      const ids = new Set(expected.map((i) => i.paciente_id));
      expect(queue.entries.map(toExternalQueueItem).filter((p) => ids.has(p.paciente_id))).toEqual(
        expected.map(shapeOf),
      );
      for (const item of expected.filter((i) => i.escalada)) {
        const entry = queue.entries.find((e) => e.patientId === item.paciente_id);
        expect(entry?.escalation?.reason).toBe(item.motivo);
      }
    }, 180_000);
  });
}

if (officialAvailable) {
  describeWithDatabase(SUITE, suite);
} else {
  describe.skip(SUITE, () => suite(() => ''));
}
