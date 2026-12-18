import type { TargetTimesConfig } from '@vitalflow/shared';
import { EscalationPolicy } from '../../domain/policies/escalation-policy';
import { TargetTimePolicy } from '../../domain/policies/target-time-policy';
import { at, syntheticRecord as rec } from '../../domain/testing/synthetic-events.fixture';
import { ClinicalTime } from '../../domain/value-objects/clinical-time';
import { eventId, patientId } from '../../domain/value-objects/identifiers';
import { ManualClock } from '../../infrastructure/clock/manual-clock';
import { InMemoryAuditTrailReader } from '../../infrastructure/persistence/in-memory/in-memory-audit-trail.reader';
import { InMemoryUnitOfWork } from '../../infrastructure/persistence/in-memory/in-memory-unit-of-work';
import { OperationalRules } from '../alerts/operational-rules';
import { ProcessEmergencyEventUseCase } from '../events/process-emergency-event.use-case';
import type { AuditTrailReader, RecordedAuditEntry } from '../ports/audit-trail.reader.port';
import { AuditTrailQueries, IncompleteAuditEvidenceError } from './audit-trail.queries';

// Objetivos sintéticos: umbral de escalamiento C3 = 90, C4 = 180 minutos.
const targets = TargetTimePolicy.fromConfig({
  unidad: 'minutos',
  objetivo: { C1: 0, C2: 15, C3: 45, C4: 90, C5: 180 },
} as TargetTimesConfig);

async function scenario() {
  const uow = new InMemoryUnitOfWork();
  const engine = new ProcessEmergencyEventUseCase(
    uow,
    new ManualClock(ClinicalTime.parse(at('23:59'))),
    new OperationalRules(new EscalationPolicy(targets)),
  );
  const records = [
    rec.llegada('PAC-T01', '07:00'),
    rec.triage('PAC-T01', '07:00', 4),
    rec.alta('PAC-T01', '07:05'), // rechazo: alta antes de iniciar la atención
    ...['PAC-T02', 'PAC-T03', 'PAC-T04', 'PAC-T05'].flatMap((p) => [
      rec.llegada(p, '10:00'),
      rec.triage(p, '10:00', 3),
    ]),
    // 10:01: PAC-T01 espera 181 min > 180 ⇒ escala a C3 y es el quinto C3: alerta.
    rec.llegada('PAC-T06', '10:01'),
  ];
  for (const record of records) {
    await engine.processRecord(record);
  }
  return new AuditTrailQueries(new InMemoryAuditTrailReader(uow));
}

describe('AuditTrailQueries (VF-012)', () => {
  it('explica un escalamiento con la evidencia registrada al decidir', async () => {
    const queries = await scenario();
    const explanation = await queries.explainPatient(patientId('PAC-T01'));

    expect(explanation.escalation).toEqual({
      patientId: 'PAC-T01',
      at: at('10:01'),
      fromCategory: 'C4',
      toCategory: 'C3',
      waitingMinutes: 181,
      thresholdMinutes: 180,
      rule: expect.any(String) as string,
      reason: 'escalada de C4 a C3: espera 181 min > 2 x 90 min',
    });
    expect(explanation.timeline.map((l) => l.kind)).toEqual([
      'STATE_CHANGED',
      'STATE_CHANGED',
      'EVENT_REJECTED',
      'CATEGORY_ESCALATED',
    ]);
    const sequences = explanation.timeline.map((l) => l.sequence);
    expect([...sequences].sort((a, b) => a - b)).toEqual(sequences);
    expect(explanation.rejections).toHaveLength(1);
    expect(explanation.alertsCountedIn).toEqual([
      {
        at: at('10:01'),
        waitingCount: 5,
        reason: expect.stringContaining('5 pacientes') as string,
      },
    ]);
  });

  it('un paciente sin escalamiento ni alertas tiene explicación vacía en esos campos', async () => {
    const queries = await scenario();
    const explanation = await queries.explainPatient(patientId('PAC-T06'));
    expect(explanation.escalation).toBeNull();
    expect(explanation.alertsCountedIn).toEqual([]);
    expect(explanation.timeline).toHaveLength(1);
  });

  it('lista todos los escalamientos en orden de decisión', async () => {
    const queries = await scenario();
    expect((await queries.escalations()).map((e) => [e.patientId, e.toCategory])).toEqual([
      ['PAC-T01', 'C3'],
    ]);
  });

  it('una entrada sin la evidencia de su tipo es un error explícito', async () => {
    const broken: RecordedAuditEntry = {
      sequence: 7,
      kind: 'CATEGORY_ESCALATED',
      at: ClinicalTime.parse(at('10:00')),
      patientId: patientId('PAC-T09'),
      eventId: null,
      reason: 'x',
      details: { fromCategory: 'C4', toCategory: 'C3', waitingMinutes: '181', rule: 'r' },
    };
    const reader: AuditTrailReader = { find: () => Promise.resolve([broken]) };
    await expect(new AuditTrailQueries(reader).escalations()).rejects.toThrow(
      IncompleteAuditEvidenceError,
    );
    await expect(
      new AuditTrailQueries({
        find: () => Promise.resolve([{ ...broken, patientId: null }]),
      }).escalations(),
    ).rejects.toThrow('patientId');
    await expect(
      new AuditTrailQueries({
        find: () =>
          Promise.resolve([
            {
              ...broken,
              details: { ...broken.details, waitingMinutes: 181, thresholdMinutes: 180, rule: '' },
            },
          ]),
      }).escalations(),
    ).rejects.toThrow('"rule"');
  });

  it('el lector en memoria filtra por evento, tipo y límite', async () => {
    const uow = new InMemoryUnitOfWork();
    const engine = new ProcessEmergencyEventUseCase(
      uow,
      new ManualClock(ClinicalTime.parse(at('23:59'))),
    );
    const arrival = rec.llegada('PAC-T01', '07:00');
    await engine.processRecord(arrival);
    await engine.processRecord(arrival);
    const reader = new InMemoryAuditTrailReader(uow);

    expect((await reader.find({ eventId: eventId(arrival.event_id) })).map((e) => e.kind)).toEqual([
      'STATE_CHANGED',
      'EVENT_DUPLICATE_IGNORED',
    ]);
    expect(await reader.find({ kinds: ['EVENT_DUPLICATE_IGNORED'] })).toHaveLength(1);
    expect(await reader.find({}, 1)).toHaveLength(1);
  });
});
