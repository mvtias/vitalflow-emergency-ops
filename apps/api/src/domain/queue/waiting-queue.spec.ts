import type { TargetTimesConfig, TriageCategoryValue } from '@vitalflow/shared';
import { InvalidDurationError } from '../errors';
import { PatientEpisode } from '../patient/patient-episode';
import { TargetTimePolicy } from '../policies/target-time-policy';
import {
  EPISODE_FIXTURE_STATES,
  episodeIn,
  syntheticEscalation,
} from '../testing/episode-states.fixture';
import { syntheticEvent as ev } from '../testing/synthetic-events.fixture';
import { ClinicalTime } from '../value-objects/clinical-time';
import { buildWaitingQueue, type WaitingQueue } from './waiting-queue';

/** Objetivos sintéticos (distintos de los oficiales) para demostrar que no hay valores en código. */
const SYNTHETIC_TARGETS: TargetTimesConfig = {
  objetivo: { C1: 0, C2: 15, C3: 45, C4: 90, C5: 180 },
} as TargetTimesConfig;
const targets = TargetTimePolicy.fromConfig(SYNTHETIC_TARGETS);
const at = (hhmm: string) => ClinicalTime.parse(`2030-01-15T${hhmm}`);

function waiting(
  patient: string,
  arrival: string,
  triage: string,
  category: TriageCategoryValue,
): PatientEpisode {
  const { episode } = PatientEpisode.start(ev.llegada(patient, arrival));
  episode.apply(ev.triage(patient, triage, category));
  return episode;
}

const ids = (queue: WaitingQueue) => queue.entries.map((e) => e.patientId as string);

describe('Proyección de la cola de espera (VF-006, Q5)', () => {
  it('debe devolver una cola vacía con el instante de evaluación', () => {
    const queue = buildWaitingQueue([], at('10:00'), targets);
    expect(queue.entries).toEqual([]);
    expect(queue.evaluatedAt.toString()).toBe('2030-01-15T10:00');
  });

  it('debe incluir solo episodios WAITING_CARE (también escalados)', () => {
    const episodes = EPISODE_FIXTURE_STATES.map((state, i) => episodeIn(state, `PAC-T6${i}`));
    const queue = buildWaitingQueue(episodes, at('13:30'), targets);
    // WAITING_CARE: índice 1 (sin escalar) e índice 2 (escalado).
    expect(ids(queue).sort()).toEqual(['PAC-T61', 'PAC-T62']);
  });

  it('debe priorizar C1 sobre C5 aunque C5 espere más', () => {
    const queue = buildWaitingQueue(
      [waiting('PAC-T01', '08:00', '08:01', 5), waiting('PAC-T02', '09:58', '09:59', 1)],
      at('10:00'),
      targets,
    );
    expect(ids(queue)).toEqual(['PAC-T02', 'PAC-T01']);
    expect(queue.entries[1]?.placedBy).toBe('CATEGORY');
  });

  it('debe ordenar por mayor espera dentro de la misma categoría', () => {
    const queue = buildWaitingQueue(
      [waiting('PAC-T01', '09:00', '09:30', 3), waiting('PAC-T02', '09:10', '09:15', 3)],
      at('10:00'),
      targets,
    );
    expect(ids(queue)).toEqual(['PAC-T02', 'PAC-T01']);
    expect(queue.entries.map((e) => e.waitingMinutes)).toEqual([45, 30]);
    expect(queue.entries[1]?.placedBy).toBe('WAITING_TIME');
  });

  it('debe medir la espera desde el triage, no desde la llegada', () => {
    const [entry] = buildWaitingQueue(
      [waiting('PAC-T01', '07:00', '09:50', 3)],
      at('10:00'),
      targets,
    ).entries;
    expect(entry?.waitingMinutes).toBe(10);
  });

  it('debe desempatar por hora de llegada', () => {
    const queue = buildWaitingQueue(
      [waiting('PAC-T01', '09:05', '09:10', 4), waiting('PAC-T02', '09:00', '09:10', 4)],
      at('10:00'),
      targets,
    );
    expect(ids(queue)).toEqual(['PAC-T02', 'PAC-T01']);
    expect(queue.entries[1]?.placedBy).toBe('ARRIVAL_TIME');
  });

  it('debe desempatar por paciente_id sin depender de la configuración regional', () => {
    const queue = buildWaitingQueue(
      [waiting('PAC-a1', '09:00', '09:10', 4), waiting('PAC-Z1', '09:00', '09:10', 4)],
      at('10:00'),
      targets,
    );
    // Por unidades de código 'Z' (90) < 'a' (97); `localeCompare` daría el orden inverso.
    expect(ids(queue)).toEqual(['PAC-Z1', 'PAC-a1']);
    expect(queue.entries[1]?.placedBy).toBe('PATIENT_ID');
  });

  it('debe tener un comparador total, incluso ante el mismo paciente repetido en la entrada', () => {
    const episode = waiting('PAC-T01', '09:00', '09:10', 4);
    const queue = buildWaitingQueue([episode, episode], at('10:00'), targets);
    expect(queue.entries.map((e) => [e.patientId, e.placedBy])).toEqual([
      ['PAC-T01', 'FIRST'],
      ['PAC-T01', 'PATIENT_ID'],
    ]);
  });

  it('debe ser determinista ante cualquier orden de entrada', () => {
    const episodes = [
      waiting('PAC-T01', '08:00', '08:10', 3),
      waiting('PAC-T02', '08:00', '08:10', 3),
      waiting('PAC-T03', '08:05', '08:10', 3),
      waiting('PAC-T04', '08:20', '08:30', 2),
      waiting('PAC-T05', '08:00', '08:00', 5),
    ];
    const expected = ids(buildWaitingQueue(episodes, at('10:00'), targets));
    const permutations = [
      [...episodes].reverse(),
      [episodes[2], episodes[4], episodes[0], episodes[3], episodes[1]],
      [episodes[1], episodes[0], episodes[4], episodes[2], episodes[3]],
    ] as PatientEpisode[][];
    for (const permutation of permutations) {
      expect(ids(buildWaitingQueue(permutation, at('10:00'), targets))).toEqual(expected);
    }
    expect(expected).toEqual(['PAC-T04', 'PAC-T01', 'PAC-T02', 'PAC-T03', 'PAC-T05']);
  });

  describe('categoría efectiva y escalamiento existente', () => {
    it('debe ordenar por la categoría efectiva y medir el SLA contra la original', () => {
      const escalated = episodeIn('ESCALATED', 'PAC-T70'); // C4 → C3, triage 08:00
      const c3 = waiting('PAC-T71', '11:00', '12:00', 3); // C3, espera menor
      const c4 = waiting('PAC-T72', '07:00', '07:30', 4); // C4, espera mayor

      const queue = buildWaitingQueue([c4, c3, escalated], at('12:30'), targets);

      expect(ids(queue)).toEqual(['PAC-T70', 'PAC-T71', 'PAC-T72']);
      const [first] = queue.entries;
      expect(first).toMatchObject({
        escalated: true,
        waitingMinutes: 270,
        targetMinutes: 90, // objetivo de C4 (original), no de C3 (efectiva)
        targetExceeded: true,
        breachMinutes: 180,
      });
      expect(first?.originalCategory.label).toBe('C4');
      expect(first?.effectiveCategory.label).toBe('C3');
      expect(first?.escalation).toEqual(syntheticEscalation());
      expect(first?.reasons[0]).toBe('Categoría efectiva C3, escalada desde C4 a las 12:01.');
    });

    it('no debe decidir escalamientos: una espera larga sin evidencia mantiene la categoría', () => {
      const [entry] = buildWaitingQueue(
        [waiting('PAC-T01', '06:00', '06:00', 4)],
        at('12:00'),
        targets,
      ).entries;
      expect(entry).toMatchObject({ escalated: false, escalation: null, targetExceeded: true });
      expect(entry?.effectiveCategory.label).toBe('C4');
    });
  });

  describe('tiempos objetivo', () => {
    it('igualar el objetivo no es incumplimiento; superarlo sí', () => {
      const queue = buildWaitingQueue(
        [waiting('PAC-T01', '09:00', '09:15', 3), waiting('PAC-T02', '09:00', '09:14', 3)],
        at('10:00'),
        targets,
      );
      expect(queue.entries.map((e) => [e.patientId, e.waitingMinutes, e.breachMinutes])).toEqual([
        ['PAC-T02', 46, 1],
        ['PAC-T01', 45, null],
      ]);
      expect(queue.entries[1]?.reasons[1]).toBe(
        'Espera 45 min desde el triage; objetivo de C3: 45 min (dentro del objetivo).',
      );
      expect(queue.entries[0]?.reasons[1]).toContain('(excedido por 1 min)');
    });

    it('debe tratar el objetivo C1 de cero minutos: 0 cumple, 1 incumple', () => {
      const now = buildWaitingQueue(
        [waiting('PAC-T01', '09:59', '10:00', 1)],
        at('10:00'),
        targets,
      );
      const later = buildWaitingQueue(
        [waiting('PAC-T01', '09:59', '10:00', 1)],
        at('10:01'),
        targets,
      );
      expect(now.entries[0]).toMatchObject({ targetMinutes: 0, targetExceeded: false });
      expect(later.entries[0]).toMatchObject({ targetExceeded: true, breachMinutes: 1 });
    });
  });

  describe('instante de evaluación', () => {
    it('debe rechazar un instante anterior al triage de algún paciente en espera', () => {
      const episodes = [
        waiting('PAC-T01', '08:00', '08:05', 3),
        waiting('PAC-T02', '09:00', '09:30', 3),
      ];
      expect(() => buildWaitingQueue(episodes, at('09:00'), targets)).toThrow(InvalidDurationError);
      expect(() => buildWaitingQueue(episodes, at('09:00'), targets)).toThrow(/PAC-T02/);
    });

    it('debe aceptar un instante igual al triage (espera 0)', () => {
      const [entry] = buildWaitingQueue(
        [waiting('PAC-T01', '09:00', '09:30', 3)],
        at('09:30'),
        targets,
      ).entries;
      expect(entry?.waitingMinutes).toBe(0);
    });

    it('debe rechazar un instante anterior al escalamiento registrado de un paciente en espera (Q24)', () => {
      const escalated = episodeIn('ESCALATED', 'PAC-T70'); // triage 08:00, escalado 12:01
      expect(() => buildWaitingQueue([escalated], at('12:00'), targets)).toThrow(
        InvalidDurationError,
      );
      expect(() => buildWaitingQueue([escalated], at('12:00'), targets)).toThrow(
        /anterior al escalamiento de PAC-T70/,
      );
    });

    it('debe aceptar un instante igual al escalamiento registrado (Q24)', () => {
      const escalated = episodeIn('ESCALATED', 'PAC-T70'); // triage 08:00, escalado 12:01
      const [entry] = buildWaitingQueue([escalated], at('12:01'), targets).entries;
      expect(entry).toMatchObject({ escalated: true, waitingMinutes: 241 });
      expect(entry?.effectiveCategory.label).toBe('C3');
    });

    it('debe proteger episodios en espera sin triage (no restaurables)', () => {
      const broken = {
        status: 'WAITING_CARE',
        patientId: 'PAC-T99',
        originalCategory: null,
        effectiveCategory: null,
        triagedAt: null,
      } as unknown as PatientEpisode;
      expect(() => buildWaitingQueue([broken], at('10:00'), targets)).toThrow(/sin triage/);
    });
  });

  it('no debe modificar los episodios durante la consulta', () => {
    const episodes = [episodeIn('ESCALATED', 'PAC-T80'), waiting('PAC-T81', '09:00', '09:10', 2)];
    const before = JSON.stringify(episodes.map((e) => e.toSnapshot()));
    buildWaitingQueue(episodes, at('13:00'), targets);
    buildWaitingQueue([...episodes].reverse(), at('13:05'), targets);
    expect(JSON.stringify(episodes.map((e) => e.toSnapshot()))).toBe(before);
  });

  it('debe explicar cada posición', () => {
    const queue = buildWaitingQueue(
      [waiting('PAC-T01', '09:00', '09:10', 2), waiting('PAC-T02', '09:00', '09:10', 4)],
      at('10:00'),
      targets,
    );
    expect(queue.entries.map((e) => e.reasons[2])).toEqual([
      'Primero de la cola.',
      'Después de PAC-T01: categoría efectiva menos urgente.',
    ]);
    expect(queue.entries.map((e) => e.position)).toEqual([1, 2]);
  });
});
