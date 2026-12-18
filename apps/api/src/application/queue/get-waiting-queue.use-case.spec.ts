import type { TargetTimesConfig } from '@vitalflow/shared';
import { TargetTimePolicy } from '../../domain/policies/target-time-policy';
import { EPISODE_FIXTURE_STATES, episodeIn } from '../../domain/testing/episode-states.fixture';
import { syntheticRecord as rec } from '../../domain/testing/synthetic-events.fixture';
import { ClinicalTime } from '../../domain/value-objects/clinical-time';
import { ManualClock } from '../../infrastructure/clock/manual-clock';
import { InMemoryUnitOfWork } from '../../infrastructure/persistence/in-memory/in-memory-unit-of-work';
import { InMemoryWaitingEpisodesReader } from '../../infrastructure/persistence/in-memory/in-memory-waiting-episodes.reader';
import { ProcessEmergencyEventUseCase } from '../events/process-emergency-event.use-case';
import type { Clock } from '../ports/clock.port';
import type { WaitingEpisodesReader } from '../ports/waiting-episodes.reader.port';
import { GetWaitingQueueUseCase, toExternalQueueItem } from './get-waiting-queue.use-case';

const targets = TargetTimePolicy.fromConfig({
  objetivo: { C1: 0, C2: 15, C3: 45, C4: 90, C5: 180 },
} as TargetTimesConfig);

describe('Caso de uso: cola de espera', () => {
  it('debe capturar una sola hora de evaluación y leer una sola vez', async () => {
    let clockReads = 0;
    let readerCalls = 0;
    const clock: Clock = {
      now: () => {
        clockReads += 1;
        return ClinicalTime.parse('2030-01-15T13:00');
      },
    };
    const reader: WaitingEpisodesReader = {
      findWaiting: () => {
        readerCalls += 1;
        return Promise.resolve(EPISODE_FIXTURE_STATES.map((s, i) => episodeIn(s, `PAC-T6${i}`)));
      },
    };

    const queue = await new GetWaitingQueueUseCase(reader, clock, targets).execute();

    expect({ clockReads, readerCalls }).toEqual({ clockReads: 1, readerCalls: 1 });
    expect(queue.evaluatedAt.toString()).toBe('2030-01-15T13:00');
    expect(queue.entries).toHaveLength(2);
  });

  it('debe proyectar la cola del estado producido por el motor de eventos', async () => {
    const uow = new InMemoryUnitOfWork();
    const clock = new ManualClock(ClinicalTime.parse('2030-01-15T10:00'));
    const engine = new ProcessEmergencyEventUseCase(uow, clock);
    for (const record of [
      rec.llegada('PAC-T01', '09:00'),
      rec.triage('PAC-T01', '09:05', 4),
      rec.llegada('PAC-T02', '09:10'),
      rec.triage('PAC-T02', '09:12', 2),
      rec.llegada('PAC-T03', '09:20'), // sin triage: excluido
      rec.llegada('PAC-T04', '09:00'),
      rec.triage('PAC-T04', '09:01', 1),
      rec.inicioAtencion('PAC-T04', '09:02'), // en atención: excluido
    ]) {
      await engine.processRecord(record);
    }

    const queue = await new GetWaitingQueueUseCase(
      new InMemoryWaitingEpisodesReader(uow),
      clock,
      targets,
    ).execute();

    expect(queue.entries.map(toExternalQueueItem)).toEqual([
      { paciente_id: 'PAC-T02', categoria_efectiva: 2, escalada: false },
      { paciente_id: 'PAC-T01', categoria_efectiva: 4, escalada: false },
    ]);
    expect(queue.entries[0]).toMatchObject({ waitingMinutes: 48, breachMinutes: 33 });
  });

  it('no debe modificar el estado al consultar', async () => {
    const uow = new InMemoryUnitOfWork();
    const engine = new ProcessEmergencyEventUseCase(
      uow,
      new ManualClock(ClinicalTime.parse('2030-01-15T10:00')),
    );
    await engine.processRecord(rec.llegada('PAC-T01', '09:00'));
    await engine.processRecord(rec.triage('PAC-T01', '09:05', 3));
    const before = JSON.stringify([...uow.state.episodes.values()]);

    const reader = new InMemoryWaitingEpisodesReader(uow);
    const [first] = await reader.findWaiting();
    const [second] = await reader.findWaiting();
    expect(first).not.toBe(second);
    await new GetWaitingQueueUseCase(
      reader,
      new ManualClock(ClinicalTime.parse('2030-01-15T11:00')),
      targets,
    ).execute();

    expect(JSON.stringify([...uow.state.episodes.values()])).toBe(before);
  });

  it('debe mapear a la forma oficial sin campos internos', () => {
    const [entry] = [episodeIn('ESCALATED', 'PAC-T70')].map(
      (e) =>
        new GetWaitingQueueUseCase(
          { findWaiting: () => Promise.resolve([e]) },
          new ManualClock(ClinicalTime.parse('2030-01-15T12:30')),
          targets,
        ),
    );
    return entry!.execute().then((queue) => {
      expect(queue.entries.map(toExternalQueueItem)).toEqual([
        { paciente_id: 'PAC-T70', categoria_efectiva: 3, escalada: true },
      ]);
    });
  });
});
