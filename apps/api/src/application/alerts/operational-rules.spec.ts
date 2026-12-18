import type { TargetTimesConfig } from '@vitalflow/shared';
import { EscalationPolicy } from '../../domain/policies/escalation-policy';
import { TargetTimePolicy } from '../../domain/policies/target-time-policy';
import { at, syntheticRecord as rec } from '../../domain/testing/synthetic-events.fixture';
import { ClinicalTime } from '../../domain/value-objects/clinical-time';
import { eventId, patientId } from '../../domain/value-objects/identifiers';
import { ManualClock } from '../../infrastructure/clock/manual-clock';
import { InMemoryUnitOfWork } from '../../infrastructure/persistence/in-memory/in-memory-unit-of-work';
import { ProcessEmergencyEventUseCase } from '../events/process-emergency-event.use-case';
import type { UnitOfWork } from '../ports/unit-of-work.port';
import {
  ListSaturationAlertsUseCase,
  toExternalAlertTimestamp,
} from './list-saturation-alerts.use-case';
import { OperationalRules } from './operational-rules';

// Objetivos sintéticos: umbrales de escalamiento C3 = 240 min (no interfiere en las ventanas de
// estas pruebas) y C4 = 2 × 150 = 300 min.
const targets = TargetTimePolicy.fromConfig({
  unidad: 'minutos',
  objetivo: { C1: 0, C2: 5, C3: 120, C4: 150, C5: 400 },
} as TargetTimesConfig);
const rules = new OperationalRules(new EscalationPolicy(targets));

function engineOver(uow: UnitOfWork, withRules = true) {
  return new ProcessEmergencyEventUseCase(
    uow,
    new ManualClock(ClinicalTime.parse(at('23:59'))),
    withRules ? rules : null,
  );
}

async function feed(engine: ProcessEmergencyEventUseCase, records: readonly unknown[]) {
  const results = [];
  for (const record of records) {
    results.push(await engine.processRecord(record));
  }
  return results;
}

/** Llegada + triage C3 en el mismo minuto para cada paciente. */
const c3At = (patient: string, hhmm: string) => [
  rec.llegada(patient, hhmm),
  rec.triage(patient, hhmm, 3),
];

const alertTimes = async (uow: UnitOfWork) =>
  (await new ListSaturationAlertsUseCase(uow).execute()).map(toExternalAlertTimestamp);

describe('Reglas operacionales por evento aceptado (VF-008)', () => {
  it('emite la primera alerta en el evento que lleva el conteo C3 a 5, con evidencia y auditoría', async () => {
    const uow = new InMemoryUnitOfWork();
    const engine = engineOver(uow);
    await feed(engine, [
      ...c3At('PAC-T01', '08:00'),
      ...c3At('PAC-T02', '08:01'),
      ...c3At('PAC-T03', '08:02'),
      ...c3At('PAC-T04', '08:03'),
      rec.llegada('PAC-T05', '08:10'),
    ]);
    expect(await alertTimes(uow)).toEqual([]);

    const trigger = rec.triage('PAC-T05', '08:14', 3);
    const result = await engine.processRecord(trigger);

    expect(result).toMatchObject({
      outcome: 'ACCEPTED',
      operational: { kind: 'EVALUATED', saturation: { kind: 'ALERT' } },
    });
    expect(await alertTimes(uow)).toEqual([at('08:14')]);
    expect(uow.state.audit.at(-1)).toMatchObject({
      kind: 'SATURATION_ALERT',
      at: ClinicalTime.parse(at('08:14')),
      eventId: trigger.event_id,
      details: {
        category: 'C3',
        waitingCount: 5,
        threshold: 5,
        cooldownMinutes: 60,
        patientIds: 'PAC-T01,PAC-T02,PAC-T03,PAC-T04,PAC-T05',
      },
    });
  });

  it('respeta el enfriamiento de 60 minutos y re-alerta con saturación sostenida', async () => {
    const uow = new InMemoryUnitOfWork();
    const engine = engineOver(uow);
    await feed(engine, [
      ...c3At('PAC-T01', '08:00'),
      ...c3At('PAC-T02', '08:00'),
      ...c3At('PAC-T03', '08:00'),
      ...c3At('PAC-T04', '08:00'),
      ...c3At('PAC-T05', '08:00'), // 08:00: alerta
      rec.llegada('PAC-T06', '08:59'), // 59 min: enfriamiento
      rec.llegada('PAC-T07', '09:00'), // 60 min: alerta
      rec.llegada('PAC-T08', '09:30'),
    ]);
    expect(await alertTimes(uow)).toEqual([at('08:00'), at('09:00')]);
  });

  it('bajar del umbral y volver a superarlo no reinicia la ventana', async () => {
    const uow = new InMemoryUnitOfWork();
    const engine = engineOver(uow);
    await feed(engine, [
      ...['PAC-T01', 'PAC-T02', 'PAC-T03', 'PAC-T04', 'PAC-T05'].flatMap((p) => c3At(p, '08:00')),
      rec.inicioAtencion('PAC-T01', '08:10'), // baja a 4
      ...c3At('PAC-T06', '08:20'), // vuelve a 5 a los 20 min: sin alerta
      rec.llegada('PAC-T07', '09:00'), // 60 min: alerta
    ]);
    expect(await alertTimes(uow)).toEqual([at('08:00'), at('09:00')]);
  });

  it('en un mismo minuto evalúa los eventos en secuencia: una sola alerta (Q29)', async () => {
    const uow = new InMemoryUnitOfWork();
    const engine = engineOver(uow);
    await feed(engine, [
      ...['PAC-T01', 'PAC-T02', 'PAC-T03', 'PAC-T04', 'PAC-T05', 'PAC-T06'].flatMap((p) =>
        c3At(p, '08:00'),
      ),
    ]);
    expect(await alertTimes(uow)).toEqual([at('08:00')]);
    expect(uow.state.audit.filter((e) => e.kind === 'SATURATION_ALERT')).toHaveLength(1);
  });

  it('cuenta la categoría efectiva tras los escalamientos vigentes en la hora del evento', async () => {
    const uow = new InMemoryUnitOfWork();
    const engine = engineOver(uow);
    await feed(engine, [
      rec.llegada('PAC-T05', '04:00'),
      rec.triage('PAC-T05', '04:00', 4), // C4: escala a C3 con espera > 300 min
      ...['PAC-T01', 'PAC-T02', 'PAC-T03', 'PAC-T04'].flatMap((p) => c3At(p, '09:00')),
      rec.llegada('PAC-T06', '09:00'), // 09:00: espera 300, no escala
    ]);
    expect(await alertTimes(uow)).toEqual([]);
    expect(uow.state.audit.some((e) => e.kind === 'OPERATIONAL_EVALUATION_SKIPPED')).toBe(false);

    const result = await engine.processRecord(rec.llegada('PAC-T07', '09:01'));

    expect(result).toMatchObject({
      operational: {
        kind: 'EVALUATED',
        escalated: [{ patientId: 'PAC-T05' }],
        saturation: { kind: 'ALERT', alert: { waitingCount: 5 } },
      },
    });
    const escalated = uow.state.episodes.get(patientId('PAC-T05'))?.escalation;
    expect(escalated?.escalatedAt.toString()).toBe(at('09:01'));
    expect(escalated?.waitingMinutes).toBe(301);
    expect(uow.state.audit.map((e) => e.kind).slice(-3)).toEqual([
      'STATE_CHANGED',
      'CATEGORY_ESCALATED',
      'SATURATION_ALERT',
    ]);
  });

  it('duplicados, conflictos y rechazos no evalúan reglas (Q28)', async () => {
    const uow = new InMemoryUnitOfWork();
    const engine = engineOver(uow);
    const records = ['PAC-T01', 'PAC-T02', 'PAC-T03', 'PAC-T04'].flatMap((p) => c3At(p, '08:00'));
    await feed(engine, records);
    const auditBefore = uow.state.audit.length;

    const replay = await engine.processRecord(records[1]);
    const rejected = await engine.processRecord(rec.alta('PAC-T09', '10:00'));

    expect(replay).toMatchObject({ outcome: 'DUPLICATE' });
    expect(rejected).toMatchObject({ outcome: 'REJECTED_STATE' });
    expect(uow.state.audit.slice(auditBefore).map((e) => e.kind)).toEqual([
      'EVENT_DUPLICATE_IGNORED',
      'EVENT_REJECTED',
    ]);
    expect(await alertTimes(uow)).toEqual([]);
  });

  it('un evento tardío se confirma, pero no evalúa reglas en el pasado (Q31)', async () => {
    const uow = new InMemoryUnitOfWork();
    const engine = engineOver(uow);
    await feed(
      engine,
      ['PAC-T01', 'PAC-T02', 'PAC-T03', 'PAC-T04', 'PAC-T05'].flatMap((p) => c3At(p, '09:00')),
    );
    expect(await alertTimes(uow)).toEqual([at('09:00')]);

    const late = rec.llegada('PAC-T06', '08:30');
    const result = await engine.processRecord(late);

    expect(result).toMatchObject({ outcome: 'ACCEPTED', operational: { kind: 'SKIPPED' } });
    expect(uow.state.episodes.has(patientId('PAC-T06'))).toBe(true);
    expect(uow.state.audit.at(-1)).toMatchObject({
      kind: 'OPERATIONAL_EVALUATION_SKIPPED',
      eventId: late.event_id,
    });
    // El siguiente evento en orden evalúa con el estado completo.
    expect(await engine.processRecord(rec.llegada('PAC-T07', '10:00'))).toMatchObject({
      operational: { kind: 'EVALUATED', saturation: { kind: 'ALERT' } },
    });
  });

  it('si persistir la alerta falla, el evento tampoco se confirma (todo o nada)', async () => {
    const uow = new InMemoryUnitOfWork();
    await feed(
      engineOver(uow),
      ['PAC-T01', 'PAC-T02', 'PAC-T03', 'PAC-T04'].flatMap((p) => c3At(p, '08:00')),
    );
    const failing: UnitOfWork = {
      run: (work) =>
        uow.run((ports) =>
          work({
            ...ports,
            saturationAlerts: {
              ...ports.saturationAlerts,
              append: () => Promise.reject(new Error('almacén de alertas no disponible')),
            },
          }),
        ),
    };
    const arrival = rec.llegada('PAC-T05', '08:05');
    const triage = rec.triage('PAC-T05', '08:05', 3);
    await engineOver(failing).processRecord(arrival);

    await expect(engineOver(failing).processRecord(triage)).rejects.toThrow(
      'almacén de alertas no disponible',
    );
    expect(uow.state.episodes.get(patientId('PAC-T05'))?.status).toBe('AWAITING_TRIAGE');
    expect(uow.state.processedEvents.has(eventId(triage.event_id))).toBe(false);
    expect(await alertTimes(uow)).toEqual([]);

    // Reprocesar el mismo evento ahora sí confirma y alerta.
    await engineOver(uow).processRecord(triage);
    expect(await alertTimes(uow)).toEqual([at('08:05')]);
  });

  it('re-evalúa al releer: si el episodio ya no califica, no escala', async () => {
    const uow = new InMemoryUnitOfWork();
    await feed(engineOver(uow, false), [
      rec.llegada('PAC-T05', '04:00'),
      rec.triage('PAC-T05', '04:00', 4),
    ]);
    const outcome = await uow.run((ports) =>
      rules.applyAt(
        { ...ports, episodes: { ...ports.episodes, findByPatientId: () => Promise.resolve(null) } },
        ClinicalTime.parse(at('10:00')),
        eventId('EV-T999'),
      ),
    );
    expect(outcome).toMatchObject({ kind: 'EVALUATED', escalated: [] });
    expect(uow.state.episodes.get(patientId('PAC-T05'))?.escalation).toBeNull();
  });

  it('sin reglas configuradas, el motor conserva el comportamiento previo', async () => {
    const uow = new InMemoryUnitOfWork();
    const results = await feed(
      engineOver(uow, false),
      ['PAC-T01', 'PAC-T02', 'PAC-T03', 'PAC-T04', 'PAC-T05'].flatMap((p) => c3At(p, '08:00')),
    );
    expect(results.at(-1)).toMatchObject({ outcome: 'ACCEPTED', operational: null });
    expect(await alertTimes(uow)).toEqual([]);
  });
});

describe('Orden de bloqueos del motor con reglas operacionales (VF-011, Q33)', () => {
  /** Registra el orden en que la transacción toma el bloqueo de evaluación y lee el episodio. */
  function recording(uow: UnitOfWork) {
    const calls: string[] = [];
    const wrapped: UnitOfWork = {
      run: (work) =>
        uow.run((ports) =>
          work({
            ...ports,
            saturationAlerts: {
              ...ports.saturationAlerts,
              lockEvaluation: () => {
                calls.push('lock');
                return ports.saturationAlerts.lockEvaluation();
              },
            },
            episodes: {
              ...ports.episodes,
              findByPatientId: (id) => {
                calls.push('read-episode');
                return ports.episodes.findByPatientId(id);
              },
            },
          }),
        ),
    };
    return { wrapped, calls };
  }

  it('toma el bloqueo de evaluación antes de leer el episodio del evento', async () => {
    const { wrapped, calls } = recording(new InMemoryUnitOfWork());

    await engineOver(wrapped).processRecord(rec.llegada('PAC-T01', '08:00'));

    expect(calls[0]).toBe('lock');
    expect(calls[1]).toBe('read-episode');
  });

  it('un duplicado no toma el bloqueo ni lee el episodio', async () => {
    const { wrapped, calls } = recording(new InMemoryUnitOfWork());
    const arrival = rec.llegada('PAC-T01', '08:00');
    await engineOver(wrapped).processRecord(arrival);
    calls.length = 0;

    expect(await engineOver(wrapped).processRecord(arrival)).toMatchObject({
      outcome: 'DUPLICATE',
    });
    expect(calls).toEqual([]);
  });

  it('sin reglas operacionales no toma el bloqueo de evaluación', async () => {
    const { wrapped, calls } = recording(new InMemoryUnitOfWork());

    await engineOver(wrapped, false).processRecord(rec.llegada('PAC-T01', '08:00'));

    expect(calls).toEqual(['read-episode']);
  });
});
