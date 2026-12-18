import {
  DomainError,
  EscalationNotAllowedError,
  InvalidDurationError,
  InvalidEpisodeSnapshotError,
  InvalidTransitionError,
  PatientMismatchError,
  TemporalRegressionError,
} from '../errors';
import { at, syntheticEvent as ev } from '../testing/synthetic-events.fixture';
import { ClinicalTime } from '../value-objects/clinical-time';
import { TriageCategory } from '../value-objects/triage-category';
import { ESCALATION_RULE_WAIT_OVER_TWICE_TARGET, type EscalationRecord } from './escalation-record';
import { EpisodeStatus } from './episode-status';
import { PatientEpisode, type PatientEpisodeSnapshot } from './patient-episode';

const P = 'PAC-T01';
const time = (hhmm: string) => ClinicalTime.parse(at(hhmm));

function waitingEpisode(category: 3 | 4 | 5 = 4, triageAt = '08:00'): PatientEpisode {
  const { episode } = PatientEpisode.start(ev.llegada(P, '07:50'));
  episode.apply(ev.triage(P, triageAt, category));
  return episode;
}

/** Evidencia sintética coherente: umbral 2 x 100 min (valores no oficiales). */
function escalationAt(hhmm: string, overrides: Partial<EscalationRecord> = {}): EscalationRecord {
  const escalatedAt = time(hhmm);
  return {
    fromCategory: TriageCategory.of(4),
    toCategory: TriageCategory.of(3),
    escalatedAt,
    waitingMinutes: escalatedAt.minutesSince(time('08:00')),
    thresholdMinutes: 200,
    rule: ESCALATION_RULE_WAIT_OVER_TWICE_TARGET,
    reason: 'escalada sintética',
    ...overrides,
  };
}

function expectRejectedWithoutEffects(
  episode: PatientEpisode,
  action: () => unknown,
  error: new (...args: never[]) => DomainError,
) {
  const before = episode.toSnapshot();
  expect(action).toThrow(error);
  expect(episode.toSnapshot()).toEqual(before);
}

describe('Episodio de atención del paciente', () => {
  describe('ciclo de vida válido', () => {
    it('debe recorrer llegada → triage → inicio de atención → alta registrando cada transición', () => {
      const { episode, transition } = PatientEpisode.start(ev.llegada(P, '08:00'));
      const transitions = [
        transition,
        episode.apply(ev.triage(P, '08:05', 3)),
        episode.apply(ev.inicioAtencion(P, '08:40', 'BOX-2')),
        episode.apply(ev.alta(P, '09:30')),
      ];
      expect(
        transitions.map((t) => `${t.from ?? '∅'}→${t.to}@${t.at.toString().slice(11)}`),
      ).toEqual([
        '∅→AWAITING_TRIAGE@08:00',
        'AWAITING_TRIAGE→WAITING_CARE@08:05',
        'WAITING_CARE→IN_CARE@08:40',
        'IN_CARE→DISCHARGED@09:30',
      ]);
      expect(transitions.every((t) => t.patientId === P)).toBe(true);
      expect(episode.isClosed).toBe(true);
      expect(episode.toSnapshot()).toMatchObject({ careBox: 'BOX-2', closedAt: time('09:30') });
    });

    it('debe permitir hospitalización como cierre alternativo', () => {
      const episode = waitingEpisode();
      episode.apply(ev.inicioAtencion(P, '08:30'));
      expect(episode.apply(ev.hospitalizacion(P, '10:00')).to).toBe(EpisodeStatus.HOSPITALIZED);
      expect(episode.isClosed).toBe(true);
    });

    it('debe aceptar eventos consecutivos con la misma fecha_hora', () => {
      const { episode } = PatientEpisode.start(ev.llegada(P, '08:00'));
      expect(() => episode.apply(ev.triage(P, '08:00', 2))).not.toThrow();
    });

    it('debe fijar categoría original y efectiva al triar', () => {
      const episode = waitingEpisode(5);
      expect(episode.originalCategory?.label).toBe('C5');
      expect(episode.effectiveCategory?.label).toBe('C5');
      expect(episode.triagedAt?.toString()).toBe(at('08:00'));
    });

    it('no debe tener categoría antes del triage', () => {
      const { episode } = PatientEpisode.start(ev.llegada(P, '08:00'));
      expect(episode.effectiveCategory).toBeNull();
      expect(episode.status).toBe(EpisodeStatus.AWAITING_TRIAGE);
    });
  });

  describe('eventos inválidos respecto del ciclo de vida', () => {
    it('debe rechazar abrir un episodio con un evento distinto de llegada (alta antes del triage, CA4)', () => {
      expect(() => PatientEpisode.start(ev.alta(P, '08:00'))).toThrow(InvalidTransitionError);
      expect(() => PatientEpisode.start(ev.triage(P, '08:00', 3))).toThrow(InvalidTransitionError);
      expect(() => PatientEpisode.start(ev.inicioAtencion(P, '08:00'))).toThrow(
        InvalidTransitionError,
      );
    });

    it('debe rechazar un alta tras la llegada pero antes del triage, sin efectos', () => {
      const { episode } = PatientEpisode.start(ev.llegada(P, '08:00'));
      expectRejectedWithoutEffects(
        episode,
        () => episode.apply(ev.alta(P, '08:10')),
        InvalidTransitionError,
      );
    });

    it('debe rechazar el inicio de atención sin triage, sin efectos', () => {
      const { episode } = PatientEpisode.start(ev.llegada(P, '08:00'));
      expectRejectedWithoutEffects(
        episode,
        () => episode.apply(ev.inicioAtencion(P, '08:10')),
        InvalidTransitionError,
      );
    });

    it('debe rechazar una segunda llegada sobre un episodio abierto', () => {
      const { episode } = PatientEpisode.start(ev.llegada(P, '08:00'));
      expectRejectedWithoutEffects(
        episode,
        () => episode.apply(ev.llegada(P, '08:30')),
        InvalidTransitionError,
      );
    });

    it('debe rechazar un segundo triage (no hay re-triage en el contrato)', () => {
      const episode = waitingEpisode(4);
      expectRejectedWithoutEffects(
        episode,
        () => episode.apply(ev.triage(P, '08:30', 2)),
        InvalidTransitionError,
      );
    });

    it('debe rechazar cualquier evento sobre un episodio cerrado', () => {
      const episode = waitingEpisode();
      episode.apply(ev.inicioAtencion(P, '08:30'));
      episode.apply(ev.alta(P, '09:00'));
      for (const event of [
        ev.llegada(P, '10:00'),
        ev.alta(P, '10:00'),
        ev.hospitalizacion(P, '10:00'),
      ]) {
        expectRejectedWithoutEffects(episode, () => episode.apply(event), InvalidTransitionError);
      }
    });

    it('debe aceptar el ciclo correcto después de un rechazo (el rechazo no corrompe el estado)', () => {
      const { episode } = PatientEpisode.start(ev.llegada(P, '08:00'));
      expect(() => episode.apply(ev.inicioAtencion(P, '08:05'))).toThrow(InvalidTransitionError);
      episode.apply(ev.triage(P, '08:10', 3));
      expect(episode.apply(ev.inicioAtencion(P, '08:20')).to).toBe(EpisodeStatus.IN_CARE);
    });

    it('debe rechazar un evento con fecha_hora anterior al último evento del episodio', () => {
      const { episode } = PatientEpisode.start(ev.llegada(P, '08:00'));
      expectRejectedWithoutEffects(
        episode,
        () => episode.apply(ev.triage(P, '07:59', 3)),
        TemporalRegressionError,
      );
    });

    it('debe rechazar eventos de otro paciente', () => {
      const { episode } = PatientEpisode.start(ev.llegada(P, '08:00'));
      expectRejectedWithoutEffects(
        episode,
        () => episode.apply(ev.triage('PAC-T99', '08:05', 3)),
        PatientMismatchError,
      );
    });

    it('debe informar estado y tipo de evento en el error de transición', () => {
      const { episode } = PatientEpisode.start(ev.llegada(P, '08:00'));
      try {
        episode.apply(ev.alta(P, '08:10'));
        fail('debió lanzar');
      } catch (error) {
        const e = error as InvalidTransitionError;
        expect(e.code).toBe('INVALID_TRANSITION');
        expect(e.currentStatus).toBe('AWAITING_TRIAGE');
        expect(e.eventType).toBe('alta');
        expect(e.message).toContain('no es válido en el estado AWAITING_TRIAGE');
      }
    });
  });

  describe('tiempo de espera (triage → inicio de atención)', () => {
    it('debe medir la espera hasta el instante entregado por el reloj', () => {
      expect(waitingEpisode(4, '08:00').waitingMinutesAt(time('10:05'))).toBe(125);
    });

    it('debe congelar la espera al iniciar la atención', () => {
      const episode = waitingEpisode(4, '08:00');
      episode.apply(ev.inicioAtencion(P, '08:45'));
      expect(episode.waitingMinutesAt(time('12:00'))).toBe(45);
    });

    it('debe rechazar medir la espera antes del triage o con un reloj anterior al triage', () => {
      const { episode } = PatientEpisode.start(ev.llegada(P, '08:00'));
      expect(() => episode.waitingMinutesAt(time('09:00'))).toThrow(InvalidDurationError);
      expect(() => waitingEpisode(4, '08:00').waitingMinutesAt(time('07:59'))).toThrow(
        InvalidDurationError,
      );
    });
  });

  describe('invariantes de escalamiento', () => {
    it('debe registrar la evidencia y cambiar solo la categoría efectiva', () => {
      const episode = waitingEpisode(4);
      episode.recordEscalation(escalationAt('11:21'));
      expect(episode.originalCategory?.label).toBe('C4');
      expect(episode.effectiveCategory?.label).toBe('C3');
      expect(episode.escalation).toMatchObject({ waitingMinutes: 201, thresholdMinutes: 200 });
    });

    it('no debe acumular escalamientos en el mismo episodio', () => {
      const episode = waitingEpisode(4);
      episode.recordEscalation(escalationAt('11:21'));
      expectRejectedWithoutEffects(
        episode,
        () =>
          episode.recordEscalation(
            escalationAt('14:00', {
              fromCategory: TriageCategory.of(3),
              toCategory: TriageCategory.of(2),
            }),
          ),
        EscalationNotAllowedError,
      );
      expect(episode.effectiveCategory?.label).toBe('C3');
    });

    it('debe exigir que la espera supere estrictamente el umbral (igualdad no escala)', () => {
      const episode = waitingEpisode(4);
      expectRejectedWithoutEffects(
        episode,
        () => episode.recordEscalation(escalationAt('11:20')),
        EscalationNotAllowedError,
      );
    });

    it.each<[string, Partial<EscalationRecord>]>([
      ['origen distinto a la categoría original', { fromCategory: TriageCategory.of(5) }],
      ['salto de más de un paso', { toCategory: TriageCategory.of(2) }],
      ['espera inconsistente con el triage', { waitingMinutes: 500 }],
    ])('debe rechazar evidencia con %s', (_caso, override) => {
      const episode = waitingEpisode(4);
      expectRejectedWithoutEffects(
        episode,
        () => episode.recordEscalation(escalationAt('11:21', override)),
        EscalationNotAllowedError,
      );
    });

    it('debe rechazar un escalamiento anterior al triage', () => {
      const episode = waitingEpisode(4);
      expectRejectedWithoutEffects(
        episode,
        () => episode.recordEscalation(escalationAt('11:21', { escalatedAt: time('07:00') })),
        EscalationNotAllowedError,
      );
    });

    it('debe rechazar escalar a quien no espera atención', () => {
      const { episode } = PatientEpisode.start(ev.llegada(P, '07:50'));
      expect(() => episode.recordEscalation(escalationAt('11:21'))).toThrow(
        EscalationNotAllowedError,
      );
      const inCare = waitingEpisode(4);
      inCare.apply(ev.inicioAtencion(P, '09:00'));
      expect(() => inCare.recordEscalation(escalationAt('11:21'))).toThrow(
        EscalationNotAllowedError,
      );
    });
  });

  describe('Q26: inicio de atención frente a un escalamiento registrado', () => {
    const escalated = () => {
      const episode = waitingEpisode(4);
      episode.recordEscalation(escalationAt('11:21'));
      return episode;
    };

    it('debe rechazar un inicio de atención anterior al escalamiento, sin efectos', () => {
      const episode = escalated();
      expectRejectedWithoutEffects(
        episode,
        () => episode.apply(ev.inicioAtencion(P, '11:20')),
        TemporalRegressionError,
      );
      expect(episode.status).toBe(EpisodeStatus.WAITING_CARE);
      expect(episode.escalation?.escalatedAt.toString()).toBe(at('11:21'));
      expect(episode.effectiveCategory?.label).toBe('C3');
    });

    it('debe informar el código TEMPORAL_REGRESSION y la hora del escalamiento', () => {
      const episode = escalated();
      try {
        episode.apply(ev.inicioAtencion(P, '09:00'));
        throw new Error('se esperaba un rechazo');
      } catch (error) {
        expect(error).toBeInstanceOf(TemporalRegressionError);
        expect((error as DomainError).code).toBe('TEMPORAL_REGRESSION');
        expect((error as Error).message).toContain('escalamiento registrado');
        expect((error as Error).message).toContain(at('11:21'));
      }
    });

    it('debe aceptar un inicio de atención en el mismo minuto del escalamiento', () => {
      const episode = escalated();
      expect(episode.apply(ev.inicioAtencion(P, '11:21')).to).toBe(EpisodeStatus.IN_CARE);
      expect(episode.waitingMinutesAt(time('23:00'))).toBe(201);
      expect(episode.escalation).not.toBeNull();
    });

    it('debe aceptar un inicio de atención posterior al escalamiento', () => {
      const episode = escalated();
      expect(episode.apply(ev.inicioAtencion(P, '11:22')).to).toBe(EpisodeStatus.IN_CARE);
      expect(episode.effectiveCategory?.label).toBe('C3');
    });

    it('sin escalamiento, la regla de ciclo de vida no cambia (no regresión)', () => {
      const episode = waitingEpisode(4);
      expect(episode.apply(ev.inicioAtencion(P, '08:00')).to).toBe(EpisodeStatus.IN_CARE);
    });

    it('tras el rechazo, el ciclo continúa con un inicio válido', () => {
      const episode = escalated();
      expect(() => episode.apply(ev.inicioAtencion(P, '10:00'))).toThrow(TemporalRegressionError);
      episode.apply(ev.inicioAtencion(P, '11:30'));
      expect(episode.apply(ev.alta(P, '12:00')).to).toBe(EpisodeStatus.DISCHARGED);
      expect(episode.escalation?.escalatedAt.toString()).toBe(at('11:21'));
    });
  });

  describe('instantáneas para persistencia', () => {
    it('debe restaurar un episodio equivalente desde su instantánea', () => {
      const episode = waitingEpisode(4);
      episode.recordEscalation(escalationAt('11:21'));
      const restored = PatientEpisode.restore(episode.toSnapshot());
      expect(restored.toSnapshot()).toEqual(episode.toSnapshot());
      expect(restored.patientId).toBe(P);
      expect(restored.effectiveCategory?.label).toBe('C3');
      expect(restored.apply(ev.inicioAtencion(P, '11:30')).to).toBe('IN_CARE');
    });

    it('debe restaurar un episodio atendido en el mismo minuto del escalamiento (Q26)', () => {
      const episode = waitingEpisode(4);
      episode.recordEscalation(escalationAt('11:21'));
      episode.apply(ev.inicioAtencion(P, '11:21'));
      expect(PatientEpisode.restore(episode.toSnapshot()).toSnapshot()).toEqual(
        episode.toSnapshot(),
      );
    });

    it('no debe exponer estado mutable a través de la instantánea', () => {
      const episode = waitingEpisode(4);
      const snapshot = episode.toSnapshot() as { status: string };
      snapshot.status = 'DISCHARGED';
      expect(episode.status).toBe('WAITING_CARE');
    });

    const base = (): PatientEpisodeSnapshot => waitingEpisode(4).toSnapshot();

    it.each<[string, (s: PatientEpisodeSnapshot) => PatientEpisodeSnapshot]>([
      ['estado desconocido', (s) => ({ ...s, status: 'PERDIDO' as EpisodeStatus })],
      ['triage faltante en espera', (s) => ({ ...s, triagedAt: null })],
      ['box en un paciente que aún espera', (s) => ({ ...s, careBox: 'BOX-1' as never })],
      ['línea de tiempo que retrocede', (s) => ({ ...s, triagedAt: time('07:00') })],
      [
        'escalamiento que no parte de la categoría original',
        (s) => ({
          ...s,
          escalation: escalationAt('11:21', { fromCategory: TriageCategory.of(5) }),
        }),
      ],
      [
        'inicio de atención anterior al escalamiento (Q26)',
        (s) => ({
          ...s,
          status: 'IN_CARE',
          escalation: escalationAt('11:21'),
          careStartedAt: time('11:20'),
          careBox: 'BOX-1' as never,
        }),
      ],
      [
        'escalamiento anterior al triage',
        (s) => ({ ...s, escalation: escalationAt('11:21', { escalatedAt: time('07:55') }) }),
      ],
      [
        'escalamiento sin categoría original',
        (s) => ({
          ...s,
          status: 'AWAITING_TRIAGE',
          triagedAt: null,
          originalCategory: null,
          escalation: escalationAt('11:21'),
        }),
      ],
    ])('debe rechazar una instantánea con %s', (_caso, corrupt) => {
      expect(() => PatientEpisode.restore(corrupt(base()))).toThrow(InvalidEpisodeSnapshotError);
    });
  });
});
