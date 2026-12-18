import type { PrismaClient } from '@prisma/client';
import type { TargetTimesConfig } from '@vitalflow/shared';
import { OperationalRules } from '../../apps/api/src/application/alerts/operational-rules';
import { AuditTrailQueries } from '../../apps/api/src/application/audit/audit-trail.queries';
import { ProcessEmergencyEventUseCase } from '../../apps/api/src/application/events/process-emergency-event.use-case';
import type { UnitOfWork } from '../../apps/api/src/application/ports/unit-of-work.port';
import { EscalationPolicy } from '../../apps/api/src/domain/policies/escalation-policy';
import { TargetTimePolicy } from '../../apps/api/src/domain/policies/target-time-policy';
import {
  at,
  syntheticRecord as rec,
} from '../../apps/api/src/domain/testing/synthetic-events.fixture';
import { ClinicalTime } from '../../apps/api/src/domain/value-objects/clinical-time';
import { patientId } from '../../apps/api/src/domain/value-objects/identifiers';
import { ManualClock } from '../../apps/api/src/infrastructure/clock/manual-clock';
import { InMemoryAuditTrailReader } from '../../apps/api/src/infrastructure/persistence/in-memory/in-memory-audit-trail.reader';
import { InMemoryUnitOfWork } from '../../apps/api/src/infrastructure/persistence/in-memory/in-memory-unit-of-work';
import {
  PersistedAuditEntryError,
  PrismaAuditTrailReader,
} from '../../apps/api/src/infrastructure/persistence/prisma/prisma-audit-trail.reader';
import { PrismaUnitOfWork } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-unit-of-work';
import {
  createMigratedSchema,
  describeWithDatabase,
  dropTestSchema,
  newClient,
} from './test-database';

// Objetivos sintéticos: umbral de escalamiento C3 = 90, C4 = 180 minutos.
const targets = TargetTimePolicy.fromConfig({
  unidad: 'minutos',
  objetivo: { C1: 0, C2: 15, C3: 45, C4: 90, C5: 180 },
} as TargetTimesConfig);
const records = [
  rec.llegada('PAC-T01', '07:00'),
  rec.triage('PAC-T01', '07:00', 4),
  rec.alta('PAC-T01', '07:05'),
  ...['PAC-T02', 'PAC-T03', 'PAC-T04', 'PAC-T05'].flatMap((p) => [
    rec.llegada(p, '10:00'),
    rec.triage(p, '10:00', 3),
  ]),
  rec.llegada('PAC-T06', '10:01'),
];

async function feed(uow: UnitOfWork) {
  const engine = new ProcessEmergencyEventUseCase(
    uow,
    new ManualClock(ClinicalTime.parse(at('23:59'))),
    new OperationalRules(new EscalationPolicy(targets)),
  );
  for (const record of records) {
    await engine.processRecord(record);
  }
}

describeWithDatabase('Bitácora de decisiones sobre PostgreSQL real (VF-012)', (baseUrl) => {
  let schema: string;
  let client: PrismaClient;

  beforeAll(async () => {
    let url: string;
    ({ schema, url } = await createMigratedSchema(baseUrl()));
    client = newClient(url);
    await feed(new PrismaUnitOfWork(client));
  });

  afterAll(async () => {
    await client?.$disconnect();
    if (schema !== undefined) {
      await dropTestSchema(baseUrl(), schema);
    }
  });

  it('la explicación persistida coincide con la del motor en memoria', async () => {
    const memory = new InMemoryUnitOfWork();
    await feed(memory);
    const fromMemory = new AuditTrailQueries(new InMemoryAuditTrailReader(memory));
    const fromDb = new AuditTrailQueries(new PrismaAuditTrailReader(client));
    const withoutSequence = <T extends { timeline: readonly { sequence: number }[] }>(e: T) => ({
      ...e,
      timeline: e.timeline.map(({ sequence: _s, ...line }) => line),
      rejections: [],
    });

    for (const id of ['PAC-T01', 'PAC-T02', 'PAC-T06']) {
      expect(withoutSequence(await fromDb.explainPatient(patientId(id)))).toEqual(
        withoutSequence(await fromMemory.explainPatient(patientId(id))),
      );
    }
    expect(await fromDb.escalations()).toEqual(await fromMemory.escalations());
  });

  it('filtra por paciente, evento y tipo, en orden de registro, con límite', async () => {
    const reader = new PrismaAuditTrailReader(client);
    const patient = await reader.find({ patientId: patientId('PAC-T01') });
    expect(patient.map((e) => e.kind)).toEqual([
      'STATE_CHANGED',
      'STATE_CHANGED',
      'EVENT_REJECTED',
      'CATEGORY_ESCALATED',
    ]);
    const sequences = patient.map((e) => e.sequence);
    expect([...sequences].sort((a, b) => a - b)).toEqual(sequences);

    const eventId = patient[0]?.eventId;
    expect(eventId).not.toBeNull();
    expect(await reader.find({ eventId: eventId! })).toHaveLength(1);
    expect(
      (await reader.find({ kinds: ['SATURATION_ALERT', 'CATEGORY_ESCALATED'] })).map((e) => e.kind),
    ).toEqual(['CATEGORY_ESCALATED', 'SATURATION_ALERT']);
    expect(await reader.find({}, 2)).toHaveLength(2);
  });

  it('una fila fuera del contrato es un error de infraestructura', async () => {
    const { schema: other, url } = await createMigratedSchema(baseUrl());
    const c = newClient(url);
    try {
      await c.$executeRaw`
        INSERT INTO audit_entries (kind, at, reason, details)
        VALUES ('DESCONOCIDO', '2030-01-15 08:00', 'x', '{}')`;
      await expect(new PrismaAuditTrailReader(c).find({})).rejects.toThrow(
        PersistedAuditEntryError,
      );
      await c.auditEntry.deleteMany();
      await c.$executeRaw`
        INSERT INTO audit_entries (kind, at, reason, details)
        VALUES ('STATE_CHANGED', '2030-01-15 08:00', 'x', '{"a": [1]}')`;
      await expect(new PrismaAuditTrailReader(c).find({})).rejects.toThrow('details.a');
      await c.auditEntry.deleteMany();
      await c.$executeRaw`
        INSERT INTO audit_entries (kind, at, patient_id, reason, details)
        VALUES ('STATE_CHANGED', '2030-01-15 08:00', '', 'x', '{}')`;
      await expect(new PrismaAuditTrailReader(c).find({})).rejects.toThrow(
        PersistedAuditEntryError,
      );
    } finally {
      await c.$disconnect();
      await dropTestSchema(baseUrl(), other);
    }
  });
});
