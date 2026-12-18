import type { TriageCategoryValue } from '@vitalflow/shared';
import { InvalidDurationError } from '../errors';
import { ESCALATION_RULE_WAIT_OVER_TWICE_TARGET } from '../patient/escalation-record';
import { PatientEpisode } from '../patient/patient-episode';
import { EPISODE_FIXTURE_STATES, episodeIn } from '../testing/episode-states.fixture';
import { at, syntheticEvent as ev } from '../testing/synthetic-events.fixture';
import { ClinicalTime } from '../value-objects/clinical-time';
import { TriageCategory } from '../value-objects/triage-category';
import {
  SATURATION_CATEGORY,
  SATURATION_COOLDOWN_MINUTES,
  SATURATION_THRESHOLD,
  evaluateSaturation,
  evaluationInstantConflict,
} from './saturation-policy';

const t = (hhmm: string) => ClinicalTime.parse(at(hhmm));

function waiting(patient: string, category: TriageCategoryValue, triage = '08:00'): PatientEpisode {
  const { episode } = PatientEpisode.start(ev.llegada(patient, '07:00'));
  episode.apply(ev.triage(patient, triage, category));
  return episode;
}

/** `n` pacientes C3 en espera (PAC-T10, PAC-T11, ...). */
const c3 = (n: number) => Array.from({ length: n }, (_, i) => waiting(`PAC-T${10 + i}`, 3));

function escalate(episode: PatientEpisode, from: number, to: number, hhmm: string): void {
  const escalatedAt = t(hhmm);
  const triagedAt = episode.triagedAt ?? t('08:00');
  episode.recordEscalation({
    fromCategory: TriageCategory.of(from),
    toCategory: TriageCategory.of(to),
    escalatedAt,
    waitingMinutes: escalatedAt.minutesSince(triagedAt),
    thresholdMinutes: 1,
    rule: ESCALATION_RULE_WAIT_OVER_TWICE_TARGET,
    reason: 'escalada sintética',
  });
}

describe('Regla de saturación (R7, VF-008)', () => {
  it('declara la política: C3 efectiva, umbral 5, enfriamiento 60 min', () => {
    expect(SATURATION_CATEGORY.label).toBe('C3');
    expect(SATURATION_THRESHOLD).toBe(5);
    expect(SATURATION_COOLDOWN_MINUTES).toBe(60);
  });

  describe('umbral por nivel', () => {
    it('4 pacientes C3 en espera no saturan', () => {
      expect(evaluateSaturation(c3(4), t('09:00'), null)).toEqual({
        kind: 'NO_ALERT',
        reason: 'BELOW_THRESHOLD',
        waitingCount: 4,
        minutesSinceLastAlert: null,
      });
    });

    it('5 pacientes C3 en espera emiten la primera alerta con evidencia', () => {
      expect(evaluateSaturation(c3(5), t('09:00'), null)).toEqual({
        kind: 'ALERT',
        alert: {
          at: t('09:00'),
          category: SATURATION_CATEGORY,
          waitingCount: 5,
          threshold: 5,
          cooldownMinutes: 60,
          patientIds: ['PAC-T10', 'PAC-T11', 'PAC-T12', 'PAC-T13', 'PAC-T14'],
          reason: 'Saturación en C3: 5 pacientes esperando (umbral 5); primera alerta.',
        },
      });
    });

    it('no cuenta otras categorías ni otros estados', () => {
      const others = [
        waiting('PAC-T01', 1),
        waiting('PAC-T02', 2),
        waiting('PAC-T04', 4),
        waiting('PAC-T05', 5),
        // ESCALATED es un C4 escalado a C3 que espera: sí cuenta (ver la sección siguiente).
        ...EPISODE_FIXTURE_STATES.filter((s) => s !== 'WAITING_CARE' && s !== 'ESCALATED').map(
          (s, i) => episodeIn(s, `PAC-T8${i}`),
        ),
      ];
      expect(evaluateSaturation([...c3(4), ...others], t('23:00'), null)).toMatchObject({
        kind: 'NO_ALERT',
        waitingCount: 4,
      });
    });
  });

  describe('categoría efectiva tras escalamiento (LEEME)', () => {
    it('un C4 escalado a C3 cuenta como C3', () => {
      const promoted = waiting('PAC-T20', 4);
      escalate(promoted, 4, 3, '10:00');
      expect(evaluateSaturation([...c3(4), promoted], t('10:30'), null)).toMatchObject({
        kind: 'ALERT',
        alert: { waitingCount: 5 },
      });
    });

    it('un C3 escalado a C2 deja de contar como C3', () => {
      const group = c3(5);
      escalate(group[0] as PatientEpisode, 3, 2, '10:00');
      expect(evaluateSaturation(group, t('10:30'), null)).toMatchObject({
        kind: 'NO_ALERT',
        reason: 'BELOW_THRESHOLD',
        waitingCount: 4,
      });
    });
  });

  describe('enfriamiento: ventana móvil inclusiva de 60 minutos', () => {
    it('59 minutos después no emite; 60 minutos después sí', () => {
      expect(evaluateSaturation(c3(5), t('10:13'), t('09:14'))).toEqual({
        kind: 'NO_ALERT',
        reason: 'COOLDOWN_ACTIVE',
        waitingCount: 5,
        minutesSinceLastAlert: 59,
      });
      expect(evaluateSaturation(c3(5), t('10:14'), t('09:14'))).toMatchObject({
        kind: 'ALERT',
        alert: {
          at: t('10:14'),
          reason:
            'Saturación en C3: 5 pacientes esperando (umbral 5); última alerta hace 60 min (mínimo 60).',
        },
      });
    });

    it('cambiar de hora de reloj no basta (no es ventana calendario)', () => {
      expect(evaluateSaturation(c3(5), t('10:08'), t('09:14'))).toMatchObject({
        kind: 'NO_ALERT',
        reason: 'COOLDOWN_ACTIVE',
        minutesSinceLastAlert: 54,
      });
    });

    it('el mismo minuto de la última alerta respeta el enfriamiento', () => {
      expect(evaluateSaturation(c3(6), t('09:14'), t('09:14'))).toMatchObject({
        kind: 'NO_ALERT',
        reason: 'COOLDOWN_ACTIVE',
        minutesSinceLastAlert: 0,
      });
    });

    it('bajar del umbral y volver a superarlo no reinicia la ventana', () => {
      const last = t('12:00');
      expect(evaluateSaturation(c3(4), t('12:20'), last)).toMatchObject({
        reason: 'BELOW_THRESHOLD',
      });
      expect(evaluateSaturation(c3(5), t('12:27'), last)).toMatchObject({
        reason: 'COOLDOWN_ACTIVE',
      });
      expect(evaluateSaturation(c3(5), t('13:00'), last).kind).toBe('ALERT');
    });

    it('bajo el umbral no emite aunque haya pasado más de una hora', () => {
      expect(evaluateSaturation(c3(4), t('15:00'), t('09:00'))).toMatchObject({
        reason: 'BELOW_THRESHOLD',
        minutesSinceLastAlert: 360,
      });
    });

    it('saturación sostenida: una alerta por cada ventana cumplida', () => {
      const group = c3(7);
      let last: ClinicalTime | null = null;
      const emitted: string[] = [];
      for (let minute = 0; minute <= 180; minute += 1) {
        const now = t('09:00').plusMinutes(minute);
        const result = evaluateSaturation(group, now, last);
        if (result.kind === 'ALERT') {
          last = result.alert.at;
          emitted.push(result.alert.at.toString());
        }
      }
      expect(emitted).toEqual([at('09:00'), at('10:00'), at('11:00'), at('12:00')]);
    });
  });

  describe('instante de evaluación inválido (Q24, Q30)', () => {
    it('rechaza un instante anterior a la última alerta', () => {
      expect(() => evaluateSaturation(c3(5), t('09:13'), t('09:14'))).toThrow(InvalidDurationError);
    });

    it('rechaza un instante anterior al triage de un paciente en espera', () => {
      expect(() => evaluateSaturation([waiting('PAC-T30', 3, '10:00')], t('09:59'), null)).toThrow(
        InvalidDurationError,
      );
    });

    it('rechaza un instante anterior a un escalamiento registrado', () => {
      const promoted = waiting('PAC-T31', 4);
      escalate(promoted, 4, 3, '11:00');
      expect(() => evaluateSaturation([promoted], t('10:59'), null)).toThrow(InvalidDurationError);
    });

    it('acepta instantes iguales al triage, al escalamiento y a la última alerta', () => {
      const promoted = waiting('PAC-T32', 4);
      escalate(promoted, 4, 3, '10:05');
      const fresh = waiting('PAC-T33', 3, '10:05');
      expect(evaluationInstantConflict([promoted, fresh], t('10:05'), t('10:05'))).toBeNull();
    });

    it('un ESCALATED de prueba espera en C3 y cuenta', () => {
      expect(
        evaluateSaturation([...c3(4), episodeIn('ESCALATED')], t('23:00'), null),
      ).toMatchObject({
        kind: 'ALERT',
        alert: { waitingCount: 5 },
      });
    });

    it('ignora episodios que no esperan atención al validar el instante', () => {
      expect(evaluationInstantConflict([episodeIn('IN_CARE')], t('06:00'), null)).toBeNull();
    });
  });

  it('es determinista y no muta los episodios', () => {
    const group = c3(5);
    const before = group.map((e) => e.toSnapshot());
    const a = evaluateSaturation(group, t('09:00'), null);
    const b = evaluateSaturation([...group].reverse(), t('09:00'), null);
    expect(b).toEqual(a);
    expect(group.map((e) => e.toSnapshot())).toEqual(before);
  });
});
