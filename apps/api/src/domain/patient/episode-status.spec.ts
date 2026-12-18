import { EVENT_TYPES, type EventType } from '@vitalflow/shared';
import { EpisodeStatus, isTerminalStatus, nextEpisodeStatus } from './episode-status';

const ALLOWED: ReadonlyArray<[EpisodeStatus | null, EventType, EpisodeStatus]> = [
  [null, 'llegada', 'AWAITING_TRIAGE'],
  ['AWAITING_TRIAGE', 'triage', 'WAITING_CARE'],
  ['WAITING_CARE', 'inicio_atencion', 'IN_CARE'],
  ['IN_CARE', 'alta', 'DISCHARGED'],
  ['IN_CARE', 'hospitalizacion', 'HOSPITALIZED'],
];

const STATES: ReadonlyArray<EpisodeStatus | null> = [null, ...Object.values(EpisodeStatus)];

describe('Máquina de estados del episodio', () => {
  it.each(ALLOWED)('desde %p, "%s" debe llevar a %s', (from, event, to) => {
    expect(nextEpisodeStatus(from, event)).toBe(to);
  });

  // Matriz completa: toda combinación fuera de la tabla se rechaza (6 estados x 5 eventos).
  const rejected = STATES.flatMap((from) =>
    EVENT_TYPES.filter((event) => !ALLOWED.some(([f, e]) => f === from && e === event)).map(
      (event) => [from, event] as const,
    ),
  );

  it('debe cubrir las 30 combinaciones estado-evento', () => {
    expect(rejected.length + ALLOWED.length).toBe(30);
  });

  it.each(rejected)('desde %p, "%s" debe ser una transición inválida', (from, event) => {
    expect(nextEpisodeStatus(from, event)).toBeNull();
  });

  it('debe rechazar un alta antes del triage (CA4, nivel modelo)', () => {
    expect(nextEpisodeStatus(null, 'alta')).toBeNull();
    expect(nextEpisodeStatus('AWAITING_TRIAGE', 'alta')).toBeNull();
  });

  it('debe identificar solo alta y hospitalización como terminales', () => {
    expect(Object.values(EpisodeStatus).filter(isTerminalStatus)).toEqual([
      'DISCHARGED',
      'HOSPITALIZED',
    ]);
  });
});
