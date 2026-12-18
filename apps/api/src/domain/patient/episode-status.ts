import type { EventType } from '@vitalflow/shared';

/**
 * Estado clínico-operacional de un episodio de atención (ADR-005).
 * Es independiente del estado de integración con el sistema de camas (`BedAssignmentStatus`).
 */
export const EpisodeStatus = {
  /** Llegó y espera triage. */
  AWAITING_TRIAGE: 'AWAITING_TRIAGE',
  /** Triado: está en la cola de atención. Único estado que cuenta para cola, SLA, escalamiento y saturación. */
  WAITING_CARE: 'WAITING_CARE',
  /** Inició atención en un box. */
  IN_CARE: 'IN_CARE',
  /** Terminal: alta. */
  DISCHARGED: 'DISCHARGED',
  /** Terminal: hospitalización. */
  HOSPITALIZED: 'HOSPITALIZED',
} as const;

export type EpisodeStatus = (typeof EpisodeStatus)[keyof typeof EpisodeStatus];

/**
 * Tabla de transiciones permitidas. Clave `null` = paciente sin episodio abierto.
 * Cualquier combinación ausente es una transición inválida que se rechaza sin efectos.
 */
const TRANSITIONS: ReadonlyMap<
  EpisodeStatus | null,
  Partial<Record<EventType, EpisodeStatus>>
> = new Map<EpisodeStatus | null, Partial<Record<EventType, EpisodeStatus>>>([
  [null, { llegada: EpisodeStatus.AWAITING_TRIAGE }],
  [EpisodeStatus.AWAITING_TRIAGE, { triage: EpisodeStatus.WAITING_CARE }],
  [EpisodeStatus.WAITING_CARE, { inicio_atencion: EpisodeStatus.IN_CARE }],
  [
    EpisodeStatus.IN_CARE,
    { alta: EpisodeStatus.DISCHARGED, hospitalizacion: EpisodeStatus.HOSPITALIZED },
  ],
  [EpisodeStatus.DISCHARGED, {}],
  [EpisodeStatus.HOSPITALIZED, {}],
]);

/** Estado destino de aplicar `eventType` en `current`, o `null` si la transición es inválida. */
export function nextEpisodeStatus(
  current: EpisodeStatus | null,
  eventType: EventType,
): EpisodeStatus | null {
  return TRANSITIONS.get(current)?.[eventType] ?? null;
}

export function isTerminalStatus(status: EpisodeStatus): boolean {
  return status === EpisodeStatus.DISCHARGED || status === EpisodeStatus.HOSPITALIZED;
}
