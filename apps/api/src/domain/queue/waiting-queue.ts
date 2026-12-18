import { InvalidDurationError } from '../errors';
import type { EscalationRecord } from '../patient/escalation-record';
import { EpisodeStatus } from '../patient/episode-status';
import type { PatientEpisode } from '../patient/patient-episode';
import type { TargetTimePolicy } from '../policies/target-time-policy';
import type { ClinicalTime } from '../value-objects/clinical-time';
import type { PatientId } from '../value-objects/identifiers';
import type { TriageCategory } from '../value-objects/triage-category';

/**
 * Criterio que ubica una entrada después de la anterior (Q5). `FIRST` para la primera.
 * CATEGORY y WAITING_TIME son del requisito; ARRIVAL_TIME y PATIENT_ID son desempates técnicos.
 */
export type QueuePlacementCriterion =
  'FIRST' | 'CATEGORY' | 'WAITING_TIME' | 'ARRIVAL_TIME' | 'PATIENT_ID';

/** Entrada de la proyección interna de la cola (no es un contrato oficial). */
export interface WaitingQueueEntry {
  /** 1 = el siguiente en ser atendido. */
  readonly position: number;
  readonly patientId: PatientId;
  readonly originalCategory: TriageCategory;
  /** Categoría usada para ordenar: la escalada si existe evidencia previa; si no, la original. */
  readonly effectiveCategory: TriageCategory;
  readonly escalated: boolean;
  /** Evidencia registrada previamente; la cola no decide escalamientos (VF-007). */
  readonly escalation: EscalationRecord | null;
  readonly arrivedAt: ClinicalTime;
  readonly triagedAt: ClinicalTime;
  /** Minutos desde el triage hasta el instante de evaluación. */
  readonly waitingMinutes: number;
  /** Objetivo de la categoría **original** (interpretación de SLA, ver domain-model.md). */
  readonly targetMinutes: number;
  readonly targetExceeded: boolean;
  /** Minutos por sobre el objetivo; `null` si no lo excede (igualarlo no es incumplimiento). */
  readonly breachMinutes: number | null;
  readonly placedBy: QueuePlacementCriterion;
  /** Motivos de priorización en español, legibles por el jefe de turno. */
  readonly reasons: readonly string[];
}

export interface WaitingQueue {
  /** Único instante de evaluación de toda la cola. */
  readonly evaluatedAt: ClinicalTime;
  readonly entries: readonly WaitingQueueEntry[];
}

interface Candidate {
  readonly patientId: PatientId;
  readonly originalCategory: TriageCategory;
  readonly effectiveCategory: TriageCategory;
  readonly escalation: EscalationRecord | null;
  readonly arrivedAt: ClinicalTime;
  readonly triagedAt: ClinicalTime;
  readonly waitingMinutes: number;
}

/**
 * Proyección determinista y de solo lectura de la cola de espera (VF-006).
 *
 * - Incluye solo episodios `WAITING_CARE`; excluye sin triage, en atención y cerrados.
 * - Orden (Q5): categoría efectiva ascendente (C1 primero) → minutos de espera desde el triage,
 *   descendente → hora de llegada ascendente → `paciente_id` ascendente (comparación por unidades
 *   de código, independiente de la configuración regional).
 * - Toda la cola se evalúa en un único instante `now`. Si `now` es anterior al triage o a un
 *   escalamiento ya registrado de algún paciente en espera, el instante es inválido y no se genera
 *   la cola (Q24).
 * - Solo lee los episodios (`waitingMinutesAt`, getters); nunca los modifica.
 */
export function buildWaitingQueue(
  episodes: readonly PatientEpisode[],
  now: ClinicalTime,
  targets: TargetTimePolicy,
): WaitingQueue {
  const candidates = episodes
    .filter((episode) => episode.status === EpisodeStatus.WAITING_CARE)
    .map((episode) => toCandidate(episode, now))
    .sort(compareCandidates);

  const entries = candidates.map((candidate, index) => {
    const previous = candidates[index - 1] ?? null;
    return toEntry(candidate, index + 1, previous, targets);
  });
  return { evaluatedAt: now, entries };
}

function toCandidate(episode: PatientEpisode, now: ClinicalTime): Candidate {
  const { originalCategory, effectiveCategory, triagedAt, escalation } = episode;
  if (originalCategory === null || effectiveCategory === null || triagedAt === null) {
    // Inalcanzable con episodios restaurados (restore valida WAITING_CARE); se protege igual.
    throw new InvalidDurationError(`el episodio ${episode.patientId} espera atención sin triage.`);
  }
  if (now.isBefore(triagedAt)) {
    throw new InvalidDurationError(
      `el instante de evaluación ${now.toString()} es anterior al triage de ${episode.patientId} (${triagedAt.toString()}).`,
    );
  }
  if (escalation !== null && now.isBefore(escalation.escalatedAt)) {
    throw new InvalidDurationError(
      `el instante de evaluación ${now.toString()} es anterior al escalamiento de ${episode.patientId} (${escalation.escalatedAt.toString()}).`,
    );
  }
  return {
    patientId: episode.patientId,
    originalCategory,
    effectiveCategory,
    escalation,
    arrivedAt: episode.toSnapshot().arrivedAt,
    triagedAt,
    waitingMinutes: episode.waitingMinutesAt(now),
  };
}

/** Comparador total de Q5 (negativo = `a` va antes). */
function compareCandidates(a: Candidate, b: Candidate): number {
  return (
    a.effectiveCategory.value - b.effectiveCategory.value ||
    b.waitingMinutes - a.waitingMinutes ||
    compareTimes(a.arrivedAt, b.arrivedAt) ||
    compareCodeUnits(a.patientId, b.patientId)
  );
}

function compareTimes(a: ClinicalTime, b: ClinicalTime): number {
  return a.isBefore(b) ? -1 : b.isBefore(a) ? 1 : 0;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function placementAgainst(current: Candidate, previous: Candidate | null): QueuePlacementCriterion {
  if (previous === null) {
    return 'FIRST';
  }
  if (previous.effectiveCategory.value !== current.effectiveCategory.value) {
    return 'CATEGORY';
  }
  if (previous.waitingMinutes !== current.waitingMinutes) {
    return 'WAITING_TIME';
  }
  if (!previous.arrivedAt.equals(current.arrivedAt)) {
    return 'ARRIVAL_TIME';
  }
  return 'PATIENT_ID';
}

function toEntry(
  candidate: Candidate,
  position: number,
  previous: Candidate | null,
  targets: TargetTimePolicy,
): WaitingQueueEntry {
  const { originalCategory, effectiveCategory, waitingMinutes, escalation } = candidate;
  const targetMinutes = targets.targetMinutesFor(originalCategory);
  const targetExceeded = targets.isTargetExceeded(originalCategory, waitingMinutes);
  const breachMinutes = targetExceeded ? waitingMinutes - targetMinutes : null;
  const placedBy = placementAgainst(candidate, previous);

  return {
    position,
    patientId: candidate.patientId,
    originalCategory,
    effectiveCategory,
    escalated: escalation !== null,
    escalation,
    arrivedAt: candidate.arrivedAt,
    triagedAt: candidate.triagedAt,
    waitingMinutes,
    targetMinutes,
    targetExceeded,
    breachMinutes,
    placedBy,
    reasons: reasonsFor(candidate, targetMinutes, breachMinutes, placedBy, previous),
  };
}

function reasonsFor(
  candidate: Candidate,
  targetMinutes: number,
  breachMinutes: number | null,
  placedBy: QueuePlacementCriterion,
  previous: Candidate | null,
): string[] {
  const { originalCategory, effectiveCategory, escalation, waitingMinutes } = candidate;
  const category =
    escalation === null
      ? `Categoría efectiva ${effectiveCategory.label}.`
      : `Categoría efectiva ${effectiveCategory.label}, escalada desde ${originalCategory.label} a las ${escalation.escalatedAt.toString().slice(11)}.`;
  const sla =
    breachMinutes === null
      ? `Espera ${waitingMinutes} min desde el triage; objetivo de ${originalCategory.label}: ${targetMinutes} min (dentro del objetivo).`
      : `Espera ${waitingMinutes} min desde el triage; objetivo de ${originalCategory.label}: ${targetMinutes} min (excedido por ${breachMinutes} min).`;
  return [category, sla, placementReason(candidate, placedBy, previous)];
}

function placementReason(
  candidate: Candidate,
  placedBy: QueuePlacementCriterion,
  previous: Candidate | null,
): string {
  const before = previous?.patientId ?? '';
  switch (placedBy) {
    case 'FIRST':
      return 'Primero de la cola.';
    case 'CATEGORY':
      return `Después de ${before}: categoría efectiva menos urgente.`;
    case 'WAITING_TIME':
      return `Después de ${before}: misma categoría, menor espera.`;
    case 'ARRIVAL_TIME':
      return `Después de ${before}: misma categoría y espera; llegó más tarde (desempate técnico).`;
    case 'PATIENT_ID':
      return `Después de ${before}: mismo instante de llegada; desempate técnico por paciente_id (${candidate.patientId}).`;
  }
}
