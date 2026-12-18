import { InvalidDurationError } from '../errors';
import {
  ESCALATION_RULE_WAIT_OVER_TWICE_TARGET,
  type EscalationRecord,
} from '../patient/escalation-record';
import { EpisodeStatus } from '../patient/episode-status';
import type { PatientEpisode } from '../patient/patient-episode';
import type { ClinicalTime } from '../value-objects/clinical-time';
import type { TriageCategory } from '../value-objects/triage-category';
import type { TargetTimePolicy } from './target-time-policy';

/** Categorías que pueden escalar según el enunciado (R4): C3, C4 y C5. C1 y C2 nunca escalan. */
export const ESCALABLE_CATEGORY_VALUES: readonly number[] = [3, 4, 5];

/** El umbral es el doble del objetivo de la categoría original (R4). */
export const ESCALATION_TARGET_MULTIPLIER = 2;

/**
 * Política de escalamiento (VF-007). Decide **si** un episodio debe escalar en el instante `now` y
 * construye la evidencia; no modifica el episodio (lo aplica `PatientEpisode.recordEscalation`,
 * que vuelve a validar las invariantes).
 *
 * Escala solo si, en `now`:
 * - el paciente espera atención (`WAITING_CARE`) y aún no fue escalado (una vez por episodio);
 * - su categoría **original** es C3, C4 o C5;
 * - el instante no es anterior al triage (si lo es, `InvalidDurationError`, como en Q24);
 * - la espera desde el triage es **estrictamente** mayor que 2 × el objetivo de la categoría
 *   original (`tiempos_objetivo.json`). Igualar el umbral no escala.
 *
 * El escalamiento sube exactamente un nivel y se registra en el instante de evaluación, con la
 * espera medida en ese instante. El motivo sigue el patrón de umbrales de los motivos de aceptación
 * del enunciado, construido con los valores reales del episodio y de la configuración.
 */
export class EscalationPolicy {
  constructor(private readonly targets: TargetTimePolicy) {}

  evaluate(episode: PatientEpisode, now: ClinicalTime): EscalationRecord | null {
    const { originalCategory, triagedAt } = episode;
    if (
      episode.status !== EpisodeStatus.WAITING_CARE ||
      episode.escalation !== null ||
      originalCategory === null ||
      triagedAt === null
    ) {
      return null;
    }
    // Q24: un instante anterior al triage es una evaluación inconsistente; no se ignora en silencio.
    if (now.isBefore(triagedAt)) {
      throw new InvalidDurationError(
        `el instante de evaluación ${now.toString()} es anterior al triage de ${episode.patientId} (${triagedAt.toString()}).`,
      );
    }
    if (!ESCALABLE_CATEGORY_VALUES.includes(originalCategory.value)) {
      return null;
    }
    const targetMinutes = this.targets.targetMinutesFor(originalCategory);
    const thresholdMinutes = ESCALATION_TARGET_MULTIPLIER * targetMinutes;
    const waitingMinutes = episode.waitingMinutesAt(now);
    if (!(waitingMinutes > thresholdMinutes)) {
      return null;
    }
    const toCategory = originalCategory.oneStepMoreUrgent();
    return {
      fromCategory: originalCategory,
      toCategory,
      escalatedAt: now,
      waitingMinutes,
      thresholdMinutes,
      rule: ESCALATION_RULE_WAIT_OVER_TWICE_TARGET,
      reason: escalationReason(originalCategory, toCategory, waitingMinutes, targetMinutes),
    };
  }
}

/** Motivo legible, p. ej. "escalada de C4 a C3: espera N min > 2 x T min" (valores reales). */
export function escalationReason(
  from: TriageCategory,
  to: TriageCategory,
  waitingMinutes: number,
  targetMinutes: number,
): string {
  return `escalada de ${from.label} a ${to.label}: espera ${waitingMinutes} min > ${ESCALATION_TARGET_MULTIPLIER} x ${targetMinutes} min`;
}
