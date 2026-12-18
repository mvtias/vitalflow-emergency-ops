import type { PatientEpisodeSnapshot } from '../../../domain/patient/patient-episode';
import { EPISODE_FIXTURE_STATES, episodeIn } from '../../../domain/testing/episode-states.fixture';
import {
  fromEpisodeRow,
  PersistedEpisodeError,
  toEpisodeData,
  type PatientEpisodeData,
} from './patient-episode.mapper';

/** Forma comparable de una instantánea (value objects → valores primitivos). */
const comparable = (s: PatientEpisodeSnapshot) => JSON.parse(JSON.stringify(s)) as unknown;

const data = (overrides: Partial<PatientEpisodeData> = {}): PatientEpisodeData => ({
  ...toEpisodeData(episodeIn('ESCALATED').toSnapshot()),
  ...overrides,
});

describe('Mapeo de episodios (Prisma)', () => {
  it.each(EPISODE_FIXTURE_STATES)('debe hacer round-trip completo de un episodio %s', (state) => {
    const snapshot = episodeIn(state).toSnapshot();
    const restored = fromEpisodeRow(toEpisodeData(snapshot)).toSnapshot();
    expect(comparable(restored)).toEqual(comparable(snapshot));
  });

  it('debe conservar la evidencia de escalamiento completa', () => {
    const row = toEpisodeData(episodeIn('IN_CARE').toSnapshot());
    expect(row).toMatchObject({
      originalCategory: 4,
      escalationFromCategory: 4,
      escalationToCategory: 3,
      escalationWaitingMinutes: 241,
      escalationThresholdMinutes: 240,
      escalationRule: 'ESPERA_MAYOR_AL_DOBLE_DEL_OBJETIVO',
    });
    expect(row.escalatedAt?.toISOString()).toBe('2030-01-15T12:01:00.000Z');
    expect(fromEpisodeRow(row).effectiveCategory?.label).toBe('C3');
  });

  it('debe informar filas que el dominio no acepta como error de infraestructura', () => {
    const corrupt: Partial<PatientEpisodeData>[] = [
      { escalationReason: null }, // evidencia incompleta
      { escalationRule: 'OTRA_REGLA' },
      { originalCategory: 9 },
      { triagedAt: null }, // WAITING_CARE sin triage
      { arrivedAt: new Date('2030-01-15T07:50:30.000Z') },
      { escalationFromCategory: 5 }, // no parte de la categoría original
    ];
    for (const overrides of corrupt) {
      expect(() => fromEpisodeRow(data(overrides))).toThrow(PersistedEpisodeError);
    }
  });

  it('debe propagar errores inesperados sin reinterpretarlos', () => {
    const broken = { ...data(), arrivedAt: null } as unknown as PatientEpisodeData;
    expect(() => fromEpisodeRow(broken)).toThrow(TypeError);
  });
});
