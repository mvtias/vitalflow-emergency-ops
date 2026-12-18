import type { PrismaClient } from '@prisma/client';
import type { TargetTimesConfig } from '@vitalflow/shared';
import { OperationalRules } from '../../apps/api/src/application/alerts/operational-rules';
import {
  ListSaturationAlertsUseCase,
  toExternalAlertTimestamp,
} from '../../apps/api/src/application/alerts/list-saturation-alerts.use-case';
import { ProcessEmergencyEventUseCase } from '../../apps/api/src/application/events/process-emergency-event.use-case';
import type {
  TransactionalPorts,
  UnitOfWork,
} from '../../apps/api/src/application/ports/unit-of-work.port';
import { EscalationPolicy } from '../../apps/api/src/domain/policies/escalation-policy';
import { TargetTimePolicy } from '../../apps/api/src/domain/policies/target-time-policy';
import {
  at,
  syntheticRecord as rec,
} from '../../apps/api/src/domain/testing/synthetic-events.fixture';
import { ClinicalTime } from '../../apps/api/src/domain/value-objects/clinical-time';
import { ManualClock } from '../../apps/api/src/infrastructure/clock/manual-clock';
import {
  PersistedSaturationAlertError,
  PrismaSaturationAlertStore,
} from '../../apps/api/src/infrastructure/persistence/prisma/prisma-saturation-alert.store';
import { PrismaUnitOfWork } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-unit-of-work';
import {
  createMigratedSchema,
  describeWithDatabase,
  dropTestSchema,
  newClient,
} from './test-database';

// Objetivos sintéticos: ningún escalamiento interfiere en las ventanas de estas pruebas.
const targets = TargetTimePolicy.fromConfig({
  unidad: 'minutos',
  objetivo: { C1: 0, C2: 5, C3: 300, C4: 400, C5: 500 },
} as TargetTimesConfig);
const rules = new OperationalRules(new EscalationPolicy(targets));
const minute = (hhmm: string) => new Date(`${at(hhmm)}:00.000Z`);
const c3At = (patient: string, hhmm: string) => [
  rec.llegada(patient, hhmm),
  rec.triage(patient, hhmm, 3),
];

describeWithDatabase('Alertas de saturación sobre PostgreSQL real (VF-008)', (baseUrl) => {
  let schema: string;
  let url: string;
  let client: PrismaClient;

  const engineOn = (uow: UnitOfWork) =>
    new ProcessEmergencyEventUseCase(uow, new ManualClock(ClinicalTime.parse(at('23:59'))), rules);
  const alertTimes = async (c: PrismaClient = client) =>
    (await new ListSaturationAlertsUseCase(new PrismaUnitOfWork(c)).execute()).map(
      toExternalAlertTimestamp,
    );
  async function feed(engine: ProcessEmergencyEventUseCase, records: readonly unknown[]) {
    for (const record of records) {
      await engine.processRecord(record);
    }
  }

  beforeEach(async () => {
    ({ schema, url } = await createMigratedSchema(baseUrl()));
    client = newClient(url);
  });

  afterEach(async () => {
    await client?.$disconnect();
    if (schema !== undefined) {
      await dropTestSchema(baseUrl(), schema);
    }
  });

  it('persiste la alerta y su auditoría en la transacción del evento que la dispara', async () => {
    await feed(engineOn(new PrismaUnitOfWork(client)), [
      ...['PAC-T01', 'PAC-T02', 'PAC-T03', 'PAC-T04', 'PAC-T05'].flatMap((p) => c3At(p, '08:00')),
    ]);

    expect(await client.saturationAlert.findMany()).toEqual([
      expect.objectContaining({
        at: minute('08:00'),
        category: 3,
        waitingCount: 5,
        threshold: 5,
        cooldownMinutes: 60,
        patientIds: ['PAC-T01', 'PAC-T02', 'PAC-T03', 'PAC-T04', 'PAC-T05'],
      }),
    ]);
    const audit = await client.auditEntry.findMany({ where: { kind: 'SATURATION_ALERT' } });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ at: minute('08:00'), patientId: null });
    expect(await alertTimes()).toEqual([at('08:00')]);
  });

  it('conserva el enfriamiento tras reconectar el cliente (estado durable)', async () => {
    await feed(engineOn(new PrismaUnitOfWork(client)), [
      ...['PAC-T01', 'PAC-T02', 'PAC-T03', 'PAC-T04', 'PAC-T05'].flatMap((p) => c3At(p, '08:00')),
    ]);
    await client.$disconnect();

    const reconnected = newClient(url);
    try {
      const engine = engineOn(new PrismaUnitOfWork(reconnected));
      await engine.processRecord(rec.llegada('PAC-T06', '08:59'));
      expect(await alertTimes(reconnected)).toEqual([at('08:00')]);
      await engine.processRecord(rec.llegada('PAC-T07', '09:00'));
      expect(await alertTimes(reconnected)).toEqual([at('08:00'), at('09:00')]);
    } finally {
      await reconnected.$disconnect();
    }
  });

  it('si la auditoría falla, no confirma ni el evento ni la alerta', async () => {
    await feed(engineOn(new PrismaUnitOfWork(client)), [
      ...['PAC-T01', 'PAC-T02', 'PAC-T03', 'PAC-T04'].flatMap((p) => c3At(p, '08:00')),
      rec.llegada('PAC-T05', '08:05'),
    ]);
    const real = new PrismaUnitOfWork(client);
    const failing: UnitOfWork = {
      run: (work) =>
        real.run((ports: TransactionalPorts) =>
          work({
            ...ports,
            audit: {
              append: (entry) =>
                entry.kind === 'SATURATION_ALERT'
                  ? Promise.reject(new Error('auditoría no disponible'))
                  : ports.audit.append(entry),
            },
          }),
        ),
    };
    const trigger = rec.triage('PAC-T05', '08:05', 3);

    await expect(engineOn(failing).processRecord(trigger)).rejects.toThrow(
      'auditoría no disponible',
    );
    expect(await client.saturationAlert.count()).toBe(0);
    expect(
      await client.processedEvent.findUnique({ where: { eventId: trigger.event_id } }),
    ).toBeNull();
    expect(
      await client.patientEpisode.findUnique({ where: { patientId: 'PAC-T05' } }),
    ).toMatchObject({
      status: 'AWAITING_TRIAGE',
    });

    await engineOn(real).processRecord(trigger);
    expect(await alertTimes()).toEqual([at('08:05')]);
  });

  it('evaluaciones concurrentes no emiten dos alertas dentro del enfriamiento', async () => {
    await feed(engineOn(new PrismaUnitOfWork(client)), [
      ...['PAC-T01', 'PAC-T02', 'PAC-T03', 'PAC-T04', 'PAC-T05'].flatMap((p) => c3At(p, '08:00')),
    ]);
    // Barrera: ambas transacciones aplican su evento y llegan juntas a evaluar la saturación
    // (70 min después de la última alerta: ambas podrían re-alertar si no se serializan).
    let arrivals = 0;
    let release!: () => void;
    const bothArrived = new Promise<void>((resolve) => (release = resolve));
    const racing = (c: PrismaClient): UnitOfWork => {
      const real = new PrismaUnitOfWork(c);
      return {
        run: (work) =>
          real.run((ports: TransactionalPorts) =>
            work({
              ...ports,
              saturationAlerts: {
                // Sin el bloqueo anticipado de Q33 (VF-011): esta prueba aísla el bloqueo de latest().
                lockEvaluation: () => Promise.resolve(),
                append: (alert) => ports.saturationAlerts.append(alert),
                list: () => ports.saturationAlerts.list(),
                latest: async () => {
                  if (++arrivals === 2) {
                    release();
                  }
                  await bothArrived;
                  return ports.saturationAlerts.latest();
                },
              },
            }),
          ),
      };
    };
    const second = newClient(url);
    try {
      const results = await Promise.all([
        engineOn(racing(client)).processRecord(rec.llegada('PAC-T10', '09:10')),
        engineOn(racing(second)).processRecord(rec.llegada('PAC-T11', '09:10')),
      ]);
      expect(arrivals).toBe(2);
      expect(results.map((r) => r.outcome)).toEqual(['ACCEPTED', 'ACCEPTED']);
      expect(await alertTimes()).toEqual([at('08:00'), at('09:10')]);
      expect(await client.auditEntry.count({ where: { kind: 'SATURATION_ALERT' } })).toBe(2);
    } finally {
      await second.$disconnect();
    }
  });

  it('la base rechaza alertas estructuralmente inválidas', async () => {
    const insert = (count: number, ids: string) =>
      client.$executeRawUnsafe(
        `INSERT INTO saturation_alerts (at, category, waiting_count, threshold, cooldown_minutes, patient_ids, reason)
         VALUES ('2030-01-15 08:00', 3, ${count}, 5, 60, '${ids}'::jsonb, 'prueba')`,
      );
    await expect(insert(4, '["A","B","C","D"]')).rejects.toThrow(); // bajo el umbral
    await expect(insert(5, '["A","B"]')).rejects.toThrow(); // evidencia incompleta
    await expect(
      client.$executeRawUnsafe(
        `INSERT INTO saturation_alerts (at, category, waiting_count, threshold, cooldown_minutes, patient_ids, reason)
         VALUES ('2030-01-15 08:00:30', 3, 1, 1, 60, '["A"]'::jsonb, 'prueba')`,
      ),
    ).rejects.toThrow(); // precisión de minuto
    await insert(5, '["A","B","C","D","E"]');
    await expect(insert(5, '["A","B","C","D","E"]')).rejects.toThrow(); // mismo minuto
  });

  it('una fila que el dominio no acepta se informa como error de infraestructura', async () => {
    await client.$executeRawUnsafe(
      `INSERT INTO saturation_alerts (at, category, waiting_count, threshold, cooldown_minutes, patient_ids, reason)
       VALUES ('2030-01-15 08:00', 3, 1, 1, 60, '[""]'::jsonb, 'prueba')`,
    );
    await expect(
      client.$transaction((tx) => new PrismaSaturationAlertStore(tx).list()),
    ).rejects.toThrow(PersistedSaturationAlertError);
  });
});
