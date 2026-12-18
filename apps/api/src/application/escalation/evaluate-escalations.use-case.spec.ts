import type { TargetTimesConfig } from '@vitalflow/shared';
import { EscalationPolicy } from '../../domain/policies/escalation-policy';
import { TargetTimePolicy } from '../../domain/policies/target-time-policy';
import { syntheticRecord as rec } from '../../domain/testing/synthetic-events.fixture';
import { ClinicalTime } from '../../domain/value-objects/clinical-time';
import { patientId } from '../../domain/value-objects/identifiers';
import { ManualClock } from '../../infrastructure/clock/manual-clock';
import { InMemoryUnitOfWork } from '../../infrastructure/persistence/in-memory/in-memory-unit-of-work';
import { InMemoryWaitingEpisodesReader } from '../../infrastructure/persistence/in-memory/in-memory-waiting-episodes.reader';
import { ProcessEmergencyEventUseCase } from '../events/process-emergency-event.use-case';
import type { Clock } from '../ports/clock.port';
import type { TransactionalPorts, UnitOfWork } from '../ports/unit-of-work.port';
import { GetWaitingQueueUseCase, toExternalQueueItem } from '../queue/get-waiting-queue.use-case';
import { EvaluateEscalationsUseCase } from './evaluate-escalations.use-case';

// Objetivos sintéticos: umbrales C3 = 90, C4 = 180, C5 = 360.
const targets = TargetTimePolicy.fromConfig({
  unidad: 'minutos',
  objetivo: { C1: 0, C2: 15, C3: 45, C4: 90, C5: 180 },
} as TargetTimesConfig);
const policy = new EscalationPolicy(targets);
const stored = (uow: InMemoryUnitOfWork, id: string) => uow.state.episodes.get(patientId(id));
const at = (hhmm: string) => ClinicalTime.parse(`2030-01-15T${hhmm}`);

/** Escenario sintético procesado por el motor de eventos (sin contenido oficial). */
async function scenario() {
  const uow = new InMemoryUnitOfWork();
  const engine = new ProcessEmergencyEventUseCase(uow, new ManualClock(at('12:00')));
  for (const record of [
    rec.llegada('PAC-T01', '07:55'),
    rec.triage('PAC-T01', '08:00', 4), // 12:00 → 240 > 180: escala a C3
    rec.llegada('PAC-T02', '09:00'),
    rec.triage('PAC-T02', '09:00', 4), // 12:00 → 180 = 180: no escala
    rec.llegada('PAC-T03', '07:00'),
    rec.triage('PAC-T03', '07:00', 2), // C2 nunca escala
    rec.llegada('PAC-T04', '06:00'),
    rec.triage('PAC-T04', '06:00', 5), // 12:00 → 360 = 360: no escala
    rec.llegada('PAC-T05', '10:00'),
    rec.triage('PAC-T05', '10:00', 3), // 12:00 → 120 > 90: escala a C2
    rec.llegada('PAC-T06', '06:00'),
    rec.triage('PAC-T06', '06:01', 4),
    rec.inicioAtencion('PAC-T06', '11:00'), // en atención: no escala
  ]) {
    await engine.processRecord(record);
  }
  return { uow, reader: new InMemoryWaitingEpisodesReader(uow) };
}

describe('Caso de uso: evaluar escalamientos (VF-007)', () => {
  it('escala solo a quienes superan estrictamente el umbral, en un único instante', async () => {
    const { uow, reader } = await scenario();
    let clockReads = 0;
    const clock: Clock = {
      now: () => {
        clockReads += 1;
        return at('12:00');
      },
    };

    const summary = await new EvaluateEscalationsUseCase(uow, reader, clock, policy).execute();

    expect(clockReads).toBe(1);
    expect(summary.evaluatedAt.toString()).toBe('2030-01-15T12:00');
    expect(summary.waitingCount).toBe(5);
    expect(summary.escalated.map((e) => [e.patientId, e.record.reason])).toEqual([
      ['PAC-T01', 'escalada de C4 a C3: espera 240 min > 2 x 90 min'],
      ['PAC-T05', 'escalada de C3 a C2: espera 120 min > 2 x 45 min'],
    ]);
    const persisted = stored(uow, 'PAC-T01');
    expect(persisted?.escalation?.escalatedAt.toString()).toBe('2030-01-15T12:00');
    expect(persisted?.escalation?.waitingMinutes).toBe(240);
    expect(persisted?.escalation?.thresholdMinutes).toBe(180);
    expect(stored(uow, 'PAC-T02')?.escalation).toBeNull();
    expect(stored(uow, 'PAC-T06')?.escalation).toBeNull();
  });

  it('audita cada escalamiento con motivo, momento, categorías, espera y umbral', async () => {
    const { uow, reader } = await scenario();
    const auditBefore = uow.state.audit.length;

    await new EvaluateEscalationsUseCase(
      uow,
      reader,
      new ManualClock(at('12:00')),
      policy,
    ).execute();

    const entries = uow.state.audit.slice(auditBefore);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual({
      kind: 'CATEGORY_ESCALATED',
      at: at('12:00'),
      patientId: 'PAC-T01',
      eventId: null,
      reason: 'escalada de C4 a C3: espera 240 min > 2 x 90 min',
      details: {
        rule: 'ESPERA_MAYOR_AL_DOBLE_DEL_OBJETIVO',
        fromCategory: 'C4',
        toCategory: 'C3',
        waitingMinutes: 240,
        thresholdMinutes: 180,
      },
    });
  });

  it('es idempotente: una nueva evaluación no vuelve a escalar ni audita', async () => {
    const { uow, reader } = await scenario();
    const clock = new ManualClock(at('12:00'));
    const useCase = new EvaluateEscalationsUseCase(uow, reader, clock, policy);
    await useCase.execute();
    const after = { audit: uow.state.audit.length, t01: stored(uow, 'PAC-T01') };

    clock.advanceTo(at('23:59'));
    const second = await useCase.execute();

    // A las 23:59 PAC-T02 y PAC-T04 sí superan su umbral; los ya escalados no cambian.
    expect(second.escalated.map((e) => e.patientId)).toEqual(['PAC-T02', 'PAC-T04']);
    expect(stored(uow, 'PAC-T01')).toEqual(after.t01);
    expect(uow.state.audit.length).toBe(after.audit + 2);

    const third = await useCase.execute();
    expect(third.escalated).toEqual([]);
    expect(uow.state.audit.length).toBe(after.audit + 2);
  });

  it('la cola usa la categoría efectiva escalada en el mismo instante', async () => {
    const { uow, reader } = await scenario();
    const clock = new ManualClock(at('12:00'));
    await new EvaluateEscalationsUseCase(uow, reader, clock, policy).execute();

    const queue = await new GetWaitingQueueUseCase(reader, clock, targets).execute();

    expect(queue.entries.map(toExternalQueueItem)).toEqual([
      // Misma categoría efectiva: mayor espera primero (Q5), 300 min > 120 min.
      { paciente_id: 'PAC-T03', categoria_efectiva: 2, escalada: false },
      { paciente_id: 'PAC-T05', categoria_efectiva: 2, escalada: true },
      { paciente_id: 'PAC-T01', categoria_efectiva: 3, escalada: true },
      { paciente_id: 'PAC-T02', categoria_efectiva: 4, escalada: false },
      { paciente_id: 'PAC-T04', categoria_efectiva: 5, escalada: false },
    ]);
  });

  it('re-evalúa sobre el estado vigente: no escala si el paciente ya inició atención', async () => {
    const { uow } = await scenario();
    const engine = new ProcessEmergencyEventUseCase(uow, new ManualClock(at('12:00')));
    // Lectura previa (obsoleta) con PAC-T01 aún en espera.
    const stale = await new InMemoryWaitingEpisodesReader(uow).findWaiting();
    await engine.processRecord(rec.inicioAtencion('PAC-T01', '11:30'));

    const summary = await new EvaluateEscalationsUseCase(
      uow,
      { findWaiting: () => Promise.resolve(stale) },
      new ManualClock(at('12:00')),
      policy,
    ).execute();

    expect(summary.escalated.map((e) => e.patientId)).toEqual(['PAC-T05']);
    expect(stored(uow, 'PAC-T01')?.escalation).toBeNull();
  });

  it('Q26: el motor rechaza un inicio de atención anterior al escalamiento y conserva la evidencia', async () => {
    const { uow, reader } = await scenario();
    await new EvaluateEscalationsUseCase(
      uow,
      reader,
      new ManualClock(at('12:00')),
      policy,
    ).execute();
    const before = stored(uow, 'PAC-T01');
    const engine = new ProcessEmergencyEventUseCase(uow, new ManualClock(at('12:10')));
    const late = rec.inicioAtencion('PAC-T01', '11:59');

    const result = await engine.processRecord(late);

    expect(result).toMatchObject({ outcome: 'REJECTED_STATE', code: 'TEMPORAL_REGRESSION' });
    expect(stored(uow, 'PAC-T01')).toEqual(before);
    expect(uow.state.audit.at(-1)).toMatchObject({
      kind: 'EVENT_REJECTED',
      patientId: 'PAC-T01',
      eventId: late.event_id,
      details: { code: 'TEMPORAL_REGRESSION' },
    });
    // Igual al escalamiento es válido.
    expect(await engine.processRecord(rec.inicioAtencion('PAC-T01', '12:00'))).toMatchObject({
      outcome: 'ACCEPTED',
    });
    expect(stored(uow, 'PAC-T01')?.escalation?.escalatedAt.toString()).toBe('2030-01-15T12:00');
  });

  it('omite un candidato que ya no existe al abrir la transacción', async () => {
    const { reader } = await scenario();
    const stale = await reader.findWaiting();
    const empty = new InMemoryUnitOfWork();

    const summary = await new EvaluateEscalationsUseCase(
      empty,
      { findWaiting: () => Promise.resolve(stale) },
      new ManualClock(at('12:00')),
      policy,
    ).execute();

    expect(summary.escalated).toEqual([]);
    expect(empty.state.audit).toEqual([]);
  });

  it('si la auditoría falla no confirma el escalamiento (rollback) y se puede reintentar', async () => {
    const { uow, reader } = await scenario();
    const failingAudit: UnitOfWork = {
      run: (work) =>
        uow.run((ports: TransactionalPorts) =>
          work({
            ...ports,
            audit: { append: () => Promise.reject(new Error('auditoría no disponible')) },
          }),
        ),
    };
    const clock = new ManualClock(at('12:00'));

    await expect(
      new EvaluateEscalationsUseCase(failingAudit, reader, clock, policy).execute(),
    ).rejects.toThrow('auditoría no disponible');
    expect(stored(uow, 'PAC-T01')?.escalation).toBeNull();
    expect(uow.state.audit.some((e) => e.kind === 'CATEGORY_ESCALATED')).toBe(false);

    const retry = await new EvaluateEscalationsUseCase(uow, reader, clock, policy).execute();
    expect(retry.escalated.map((e) => e.patientId)).toEqual(['PAC-T01', 'PAC-T05']);
  });

  it('sin pacientes en espera no abre transacciones', async () => {
    let runs = 0;
    const uow: UnitOfWork = {
      run: () => {
        runs += 1;
        return Promise.reject(new Error('no debería abrirse'));
      },
    };
    const summary = await new EvaluateEscalationsUseCase(
      uow,
      { findWaiting: () => Promise.resolve([]) },
      new ManualClock(at('12:00')),
      policy,
    ).execute();
    expect(summary).toEqual({ evaluatedAt: at('12:00'), waitingCount: 0, escalated: [] });
    expect(runs).toBe(0);
  });
});
