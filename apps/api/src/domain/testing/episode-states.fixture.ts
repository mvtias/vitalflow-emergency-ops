import {
  ESCALATION_RULE_WAIT_OVER_TWICE_TARGET,
  type EscalationRecord,
} from '../patient/escalation-record';
import { PatientEpisode } from '../patient/patient-episode';
import { ClinicalTime } from '../value-objects/clinical-time';
import { TriageCategory } from '../value-objects/triage-category';
import { syntheticEvent as ev } from './synthetic-events.fixture';

/**
 * Episodios sintéticos en cada estado, construidos solo con transiciones del dominio (sin
 * contenido oficial). La evidencia de escalamiento es de prueba: la política real es de VF-007.
 */
export type EpisodeFixtureState =
  'AWAITING_TRIAGE' | 'WAITING_CARE' | 'ESCALATED' | 'IN_CARE' | 'DISCHARGED' | 'HOSPITALIZED';

export const EPISODE_FIXTURE_STATES: readonly EpisodeFixtureState[] = [
  'AWAITING_TRIAGE',
  'WAITING_CARE',
  'ESCALATED',
  'IN_CARE',
  'DISCHARGED',
  'HOSPITALIZED',
];

/** Escalamiento C4 → C3 a las 12:01 de un triage a las 08:00 (espera 241 > umbral 240). */
export function syntheticEscalation(): EscalationRecord {
  return {
    fromCategory: TriageCategory.of(4),
    toCategory: TriageCategory.of(3),
    escalatedAt: ClinicalTime.parse('2030-01-15T12:01'),
    waitingMinutes: 241,
    thresholdMinutes: 240,
    rule: ESCALATION_RULE_WAIT_OVER_TWICE_TARGET,
    reason: 'Evidencia sintética de prueba.',
  };
}

export function episodeIn(state: EpisodeFixtureState, patient = 'PAC-T50'): PatientEpisode {
  const { episode } = PatientEpisode.start(ev.llegada(patient, '07:50'));
  if (state === 'AWAITING_TRIAGE') {
    return episode;
  }
  episode.apply(ev.triage(patient, '08:00', 4));
  if (state === 'WAITING_CARE') {
    return episode;
  }
  episode.recordEscalation(syntheticEscalation());
  if (state === 'ESCALATED') {
    return episode;
  }
  episode.apply(ev.inicioAtencion(patient, '12:30'));
  if (state === 'IN_CARE') {
    return episode;
  }
  episode.apply(
    state === 'DISCHARGED' ? ev.alta(patient, '13:00') : ev.hospitalizacion(patient, '13:00'),
  );
  return episode;
}
