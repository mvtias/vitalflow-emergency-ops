import type { TargetTimesConfig } from '@vitalflow/shared';
import { PatientEpisode } from '../../domain/patient/patient-episode';
import { EscalationPolicy } from '../../domain/policies/escalation-policy';
import { TargetTimePolicy } from '../../domain/policies/target-time-policy';
import { buildWaitingQueue } from '../../domain/queue/waiting-queue';
import { at, syntheticEvent as ev } from '../../domain/testing/synthetic-events.fixture';
import { ClinicalTime } from '../../domain/value-objects/clinical-time';
import { summarizeQueueMetrics } from './queue-metrics';

const targets = TargetTimePolicy.fromConfig({
  unidad: 'minutos',
  objetivo: { C1: 0, C2: 15, C3: 45, C4: 90, C5: 180 },
} as TargetTimesConfig);

function waitingEpisode(
  patient: string,
  arrived: string,
  triaged: string,
  category: 1 | 2 | 3 | 4 | 5,
) {
  const { episode } = PatientEpisode.start(ev.llegada(patient, arrived));
  episode.apply(ev.triage(patient, triaged, category));
  return episode;
}

describe('summarizeQueueMetrics (VF-014)', () => {
  it('resume una cola vacía con todos los contadores en cero', () => {
    const queue = buildWaitingQueue([], ClinicalTime.parse(at('10:00')), targets);
    expect(summarizeQueueMetrics(queue)).toEqual({
      kind: 'QUEUE_DEPTH',
      evaluatedAt: at('10:00'),
      totalWaiting: 0,
      byCategory: { C1: 0, C2: 0, C3: 0, C4: 0, C5: 0 },
      escalatedCount: 0,
      slaBreachCount: 0,
      slaBreachByCategory: { C1: 0, C2: 0, C3: 0, C4: 0, C5: 0 },
      maxWaitingMinutes: 0,
      maxBreachMinutes: 0,
    });
  });

  it('calcula profundidad por categoría efectiva, brechas SLA por original y no filtra PII', () => {
    const escalatedC4 = waitingEpisode('PAC-T101', '07:00', '07:00', 4);
    const policy = new EscalationPolicy(targets);
    const record = policy.evaluate(escalatedC4, ClinicalTime.parse(at('10:30')));
    expect(record).not.toBeNull();
    if (record !== null) {
      escalatedC4.recordEscalation(record); // C4 -> C3 efectiva, espera 210 min (objetivo C4=90 ⇒ +120)
    }

    const breachedC3 = waitingEpisode('PAC-T102', '09:30', '09:30', 3); // 60 min > 45 ⇒ +15
    const withinC5 = waitingEpisode('PAC-T103', '10:00', '10:00', 5); // 30 min <= 180

    const queue = buildWaitingQueue(
      [escalatedC4, breachedC3, withinC5],
      ClinicalTime.parse(at('10:30')),
      targets,
    );
    const metric = summarizeQueueMetrics(queue);

    expect(metric).toEqual({
      kind: 'QUEUE_DEPTH',
      evaluatedAt: at('10:30'),
      totalWaiting: 3,
      byCategory: { C1: 0, C2: 0, C3: 2, C4: 0, C5: 1 },
      escalatedCount: 1,
      slaBreachCount: 2,
      slaBreachByCategory: { C1: 0, C2: 0, C3: 1, C4: 1, C5: 0 },
      maxWaitingMinutes: 210,
      maxBreachMinutes: 120,
    });

    const serialized = JSON.stringify(metric);
    expect(serialized).not.toContain('PAC-');
  });
});
