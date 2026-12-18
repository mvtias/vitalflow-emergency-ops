import type { TargetTimesConfig, TriageCategoryValue } from '@vitalflow/shared';
import { InvalidDurationError } from '../errors';
import { ESCALATION_RULE_WAIT_OVER_TWICE_TARGET } from '../patient/escalation-record';
import { PatientEpisode } from '../patient/patient-episode';
import { EPISODE_FIXTURE_STATES, episodeIn } from '../testing/episode-states.fixture';
import { syntheticEvent as ev } from '../testing/synthetic-events.fixture';
import { ClinicalTime } from '../value-objects/clinical-time';
import { TriageCategory } from '../value-objects/triage-category';
import {
  ESCALABLE_CATEGORY_VALUES,
  ESCALATION_TARGET_MULTIPLIER,
  EscalationPolicy,
  escalationReason,
} from './escalation-policy';
import { TargetTimePolicy } from './target-time-policy';

// Objetivos sintéticos (distintos de los oficiales) para no acoplar la regla a un archivo.
const targets = TargetTimePolicy.fromConfig({
  unidad: 'minutos',
  objetivo: { C1: 0, C2: 15, C3: 45, C4: 90, C5: 180 },
} as TargetTimesConfig);
const policy = new EscalationPolicy(targets);
const at = (hhmm: string) => ClinicalTime.parse(`2030-01-15T${hhmm}`);

/** Paciente triado a las 08:00 con la categoría indicada, esperando atención. */
function waiting(category: TriageCategoryValue, patient = 'PAC-T70'): PatientEpisode {
  const { episode } = PatientEpisode.start(ev.llegada(patient, '07:55'));
  episode.apply(ev.triage(patient, '08:00', category));
  return episode;
}

describe('Política de escalamiento (R4)', () => {
  it('declara las categorías escalables y el multiplicador del umbral', () => {
    expect(ESCALABLE_CATEGORY_VALUES).toEqual([3, 4, 5]);
    expect(ESCALATION_TARGET_MULTIPLIER).toBe(2);
  });

  describe('límites estrictos: espera > 2 × objetivo de la categoría original', () => {
    it.each<[TriageCategoryValue, string, number]>([
      [3, '09:29', 89],
      [3, '09:30', 90],
      [4, '10:59', 179],
      [4, '11:00', 180],
      [5, '13:59', 359],
      [5, '14:00', 360],
    ])('C%i con espera bajo o igual al umbral no escala (%s, %i min)', (cat, hhmm) => {
      expect(policy.evaluate(waiting(cat), at(hhmm))).toBeNull();
    });

    it.each<[TriageCategoryValue, string, number, number]>([
      [3, '09:31', 91, 90],
      [4, '11:01', 181, 180],
      [5, '14:01', 361, 360],
    ])('C%i escala un minuto después del umbral (%s)', (cat, hhmm, wait, threshold) => {
      const record = policy.evaluate(waiting(cat), at(hhmm));
      expect(record).not.toBeNull();
      expect(record?.waitingMinutes).toBe(wait);
      expect(record?.thresholdMinutes).toBe(threshold);
    });
  });

  it('C1 y C2 nunca escalan, por larga que sea la espera', () => {
    expect(policy.evaluate(waiting(1), at('23:59'))).toBeNull();
    expect(policy.evaluate(waiting(2), at('23:59'))).toBeNull();
  });

  it('sube exactamente un nivel y registra la evidencia completa en el instante evaluado', () => {
    const record = policy.evaluate(waiting(4), at('12:05'));
    expect(record).toEqual({
      fromCategory: TriageCategory.of(4),
      toCategory: TriageCategory.of(3),
      escalatedAt: at('12:05'),
      waitingMinutes: 245,
      thresholdMinutes: 180,
      rule: ESCALATION_RULE_WAIT_OVER_TWICE_TARGET,
      reason: 'escalada de C4 a C3: espera 245 min > 2 x 90 min',
    });
  });

  it('el umbral usa el objetivo de la configuración recibida (no valores fijos)', () => {
    const other = new EscalationPolicy(
      TargetTimePolicy.fromConfig({
        unidad: 'minutos',
        objetivo: { C1: 0, C2: 15, C3: 45, C4: 10, C5: 180 },
      } as TargetTimesConfig),
    );
    expect(other.evaluate(waiting(4), at('08:20'))).toBeNull();
    expect(other.evaluate(waiting(4), at('08:21'))?.reason).toBe(
      'escalada de C4 a C3: espera 21 min > 2 x 10 min',
    );
  });

  it('el registro producido es aceptado por las invariantes del episodio', () => {
    const episode = waiting(5);
    const record = policy.evaluate(episode, at('14:30'));
    expect(record).not.toBeNull();
    if (record !== null) {
      episode.recordEscalation(record);
    }
    expect(episode.effectiveCategory?.value).toBe(4);
    expect(episode.originalCategory?.value).toBe(5);
  });

  it('no vuelve a escalar un episodio ya escalado (una vez por episodio)', () => {
    const episode = waiting(4);
    const first = policy.evaluate(episode, at('11:30'));
    if (first !== null) {
      episode.recordEscalation(first);
    }
    expect(policy.evaluate(episode, at('23:59'))).toBeNull();
    expect(episode.effectiveCategory?.value).toBe(3);
  });

  it.each(EPISODE_FIXTURE_STATES.filter((s) => s !== 'WAITING_CARE'))(
    'no escala episodios en estado %s',
    (state) => {
      expect(policy.evaluate(episodeIn(state), at('23:59'))).toBeNull();
    },
  );

  it('rechaza un instante de evaluación anterior al triage (Q24)', () => {
    expect(() => policy.evaluate(waiting(4), at('07:59'))).toThrow(InvalidDurationError);
  });

  it('no modifica el episodio evaluado', () => {
    const episode = waiting(4);
    const before = episode.toSnapshot();
    policy.evaluate(episode, at('12:00'));
    expect(episode.toSnapshot()).toEqual(before);
  });

  it('el motivo sigue el patrón de umbrales del enunciado', () => {
    expect(escalationReason(TriageCategory.of(3), TriageCategory.of(2), 91, 45)).toBe(
      'escalada de C3 a C2: espera 91 min > 2 x 45 min',
    );
  });
});
