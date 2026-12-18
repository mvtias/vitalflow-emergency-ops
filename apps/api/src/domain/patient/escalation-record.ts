import type { ClinicalTime } from '../value-objects/clinical-time';
import type { TriageCategory } from '../value-objects/triage-category';

/** Identificador estable de la regla de escalamiento del enunciado (R4). */
export const ESCALATION_RULE_WAIT_OVER_TWICE_TARGET = 'ESPERA_MAYOR_AL_DOBLE_DEL_OBJETIVO' as const;

export type EscalationRule = typeof ESCALATION_RULE_WAIT_OVER_TWICE_TARGET;

/**
 * Evidencia de una decisión de escalamiento (explicabilidad). La decisión de *cuándo* escalar
 * es responsabilidad de VF-007; el episodio solo garantiza sus invariantes (una vez, un paso,
 * desde la categoría original, mientras espera atención).
 */
export interface EscalationRecord {
  readonly fromCategory: TriageCategory;
  readonly toCategory: TriageCategory;
  readonly escalatedAt: ClinicalTime;
  readonly waitingMinutes: number;
  readonly thresholdMinutes: number;
  readonly rule: EscalationRule;
  /** Texto explicativo legible por el jefe de turno; su formato exacto lo fija VF-007. */
  readonly reason: string;
}
