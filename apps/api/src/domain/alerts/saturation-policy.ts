import { InvalidDurationError } from '../errors';
import { EpisodeStatus } from '../patient/episode-status';
import type { PatientEpisode } from '../patient/patient-episode';
import type { ClinicalTime } from '../value-objects/clinical-time';
import type { PatientId } from '../value-objects/identifiers';
import { TriageCategory } from '../value-objects/triage-category';

/** Categoría observada por la regla de saturación (R7): se mide con la categoría **efectiva**. */
export const SATURATION_CATEGORY = TriageCategory.of(3);
/** Saturación: al menos este número de pacientes esperando en la categoría observada (R7). */
export const SATURATION_THRESHOLD = 5;
/** Como máximo una alerta por hora: ventana móvil inclusiva desde la última alerta (Q3). */
export const SATURATION_COOLDOWN_MINUTES = 60;

/** Alerta de saturación emitida: evidencia explicable y persistible. */
export interface SaturationAlert {
  readonly at: ClinicalTime;
  readonly category: TriageCategory;
  readonly waitingCount: number;
  readonly threshold: number;
  readonly cooldownMinutes: number;
  /** Pacientes contados, ordenados por unidades de código (determinista). */
  readonly patientIds: readonly PatientId[];
  readonly reason: string;
}

export type SaturationEvaluation =
  | { readonly kind: 'ALERT'; readonly alert: SaturationAlert }
  | {
      readonly kind: 'NO_ALERT';
      readonly reason: 'BELOW_THRESHOLD' | 'COOLDOWN_ACTIVE';
      readonly waitingCount: number;
      readonly minutesSinceLastAlert: number | null;
    };

/**
 * Motivo por el que `now` no es un instante válido de evaluación operacional, o `null` si lo es.
 * Un instante anterior a la última alerta (Q30), al triage de un paciente en espera o a un
 * escalamiento ya registrado (Q24) indicaría un reloj o un estado inconsistente.
 */
export function evaluationInstantConflict(
  episodes: readonly PatientEpisode[],
  now: ClinicalTime,
  lastAlertAt: ClinicalTime | null,
): string | null {
  if (lastAlertAt !== null && now.isBefore(lastAlertAt)) {
    return `el instante ${now.toString()} es anterior a la última alerta de saturación (${lastAlertAt.toString()}).`;
  }
  for (const episode of episodes) {
    if (episode.status !== EpisodeStatus.WAITING_CARE) {
      continue;
    }
    const { triagedAt, escalation } = episode;
    if (triagedAt !== null && now.isBefore(triagedAt)) {
      return `el instante ${now.toString()} es anterior al triage de ${episode.patientId} (${triagedAt.toString()}).`;
    }
    if (escalation !== null && now.isBefore(escalation.escalatedAt)) {
      return `el instante ${now.toString()} es anterior al escalamiento de ${episode.patientId} (${escalation.escalatedAt.toString()}).`;
    }
  }
  return null;
}

/**
 * Regla de saturación (VF-008, R7; Q3). Función pura: no muta los episodios.
 *
 * - Cuenta pacientes en `WAITING_CARE` cuya categoría **efectiva** es C3 (tras escalamientos ya
 *   registrados; LEEME: "esperando en C3" usa la categoría vigente).
 * - Disparo por nivel: hay saturación si el conteo es al menos `SATURATION_THRESHOLD`.
 * - Enfriamiento: no se emite si la última alerta fue hace menos de `SATURATION_COOLDOWN_MINUTES`
 *   (60 exactos sí permiten emitir). Bajar del umbral y volver a superarlo no reinicia la ventana.
 * - `now` inválido (ver `evaluationInstantConflict`): `InvalidDurationError`.
 */
export function evaluateSaturation(
  episodes: readonly PatientEpisode[],
  now: ClinicalTime,
  lastAlertAt: ClinicalTime | null,
): SaturationEvaluation {
  const conflict = evaluationInstantConflict(episodes, now, lastAlertAt);
  if (conflict !== null) {
    throw new InvalidDurationError(conflict);
  }
  const patientIds = episodes
    .filter(
      (e) =>
        e.status === EpisodeStatus.WAITING_CARE &&
        e.effectiveCategory?.equals(SATURATION_CATEGORY) === true,
    )
    .map((e) => e.patientId)
    // Orden por defecto de JavaScript: unidades de código UTF-16, sin configuración regional.
    .sort();
  const waitingCount = patientIds.length;
  const minutesSinceLastAlert = lastAlertAt === null ? null : now.minutesSince(lastAlertAt);

  if (waitingCount < SATURATION_THRESHOLD) {
    return { kind: 'NO_ALERT', reason: 'BELOW_THRESHOLD', waitingCount, minutesSinceLastAlert };
  }
  if (minutesSinceLastAlert !== null && minutesSinceLastAlert < SATURATION_COOLDOWN_MINUTES) {
    return { kind: 'NO_ALERT', reason: 'COOLDOWN_ACTIVE', waitingCount, minutesSinceLastAlert };
  }
  return {
    kind: 'ALERT',
    alert: {
      at: now,
      category: SATURATION_CATEGORY,
      waitingCount,
      threshold: SATURATION_THRESHOLD,
      cooldownMinutes: SATURATION_COOLDOWN_MINUTES,
      patientIds,
      reason: saturationReason(waitingCount, minutesSinceLastAlert),
    },
  };
}

function saturationReason(waitingCount: number, minutesSinceLastAlert: number | null): string {
  const base = `Saturación en ${SATURATION_CATEGORY.label}: ${waitingCount} pacientes esperando (umbral ${SATURATION_THRESHOLD})`;
  return minutesSinceLastAlert === null
    ? `${base}; primera alerta.`
    : `${base}; última alerta hace ${minutesSinceLastAlert} min (mínimo ${SATURATION_COOLDOWN_MINUTES}).`;
}
