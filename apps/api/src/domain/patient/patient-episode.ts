import {
  EscalationNotAllowedError,
  InvalidDurationError,
  InvalidEpisodeSnapshotError,
  InvalidTransitionError,
  PatientMismatchError,
  TemporalRegressionError,
} from '../errors';
import type { EmergencyEvent } from '../events/emergency-event';
import { ClinicalTime } from '../value-objects/clinical-time';
import type { BoxId, EventId, PatientId } from '../value-objects/identifiers';
import type { TriageCategory } from '../value-objects/triage-category';
import type { EscalationRecord } from './escalation-record';
import { EpisodeStatus, isTerminalStatus, nextEpisodeStatus } from './episode-status';

/** Registro de un cambio de estado aceptado (base de la auditoría de VF-012). */
export interface StateTransition {
  readonly patientId: PatientId;
  readonly eventId: EventId;
  readonly eventType: EmergencyEvent['type'];
  readonly from: EpisodeStatus | null;
  readonly to: EpisodeStatus;
  readonly at: ClinicalTime;
}

/** Forma persistible del episodio (los repositorios mapean desde/hacia esta estructura). */
export interface PatientEpisodeSnapshot {
  readonly patientId: PatientId;
  readonly status: EpisodeStatus;
  readonly arrivedAt: ClinicalTime;
  readonly triagedAt: ClinicalTime | null;
  readonly originalCategory: TriageCategory | null;
  readonly escalation: EscalationRecord | null;
  readonly careStartedAt: ClinicalTime | null;
  readonly careBox: BoxId | null;
  readonly closedAt: ClinicalTime | null;
}

type MutableSnapshot = { -readonly [K in keyof PatientEpisodeSnapshot]: PatientEpisodeSnapshot[K] };

/**
 * Episodio de atención de un paciente: raíz de agregado del núcleo de urgencia.
 *
 * Identidad: `paciente_id` (un episodio por paciente; ver ADR-005 y preguntas abiertas).
 * Invariantes protegidas aquí:
 * - Solo transiciones de la tabla `EpisodeStatus`; un evento rechazado no produce efectos.
 * - La `fecha_hora` de los eventos de un episodio no retrocede, y el inicio de atención no es
 *   anterior a un escalamiento ya registrado (Q26).
 * - La categoría original es inmutable; el escalamiento ocurre a lo más una vez, un paso,
 *   mientras el paciente espera atención, y su evidencia debe ser consistente.
 */
export class PatientEpisode {
  private constructor(private readonly state: MutableSnapshot) {}

  /** Abre un episodio. Solo una `llegada` puede hacerlo (p. ej. un alta sin llegada se rechaza). */
  static start(event: EmergencyEvent): { episode: PatientEpisode; transition: StateTransition } {
    if (nextEpisodeStatus(null, event.type) === null) {
      throw new InvalidTransitionError(null, event.type);
    }
    const episode = new PatientEpisode({
      patientId: event.patientId,
      status: EpisodeStatus.AWAITING_TRIAGE,
      arrivedAt: event.occurredAt,
      triagedAt: null,
      originalCategory: null,
      escalation: null,
      careStartedAt: null,
      careBox: null,
      closedAt: null,
    });
    return { episode, transition: transitionOf(event, null, EpisodeStatus.AWAITING_TRIAGE) };
  }

  static restore(snapshot: PatientEpisodeSnapshot): PatientEpisode {
    assertSnapshotConsistency(snapshot);
    return new PatientEpisode({ ...snapshot });
  }

  /** Aplica un evento del mismo paciente. Valida todo antes de mutar: si lanza, no hubo cambios. */
  apply(event: EmergencyEvent): StateTransition {
    if (event.patientId !== this.state.patientId) {
      throw new PatientMismatchError(this.state.patientId, event.patientId);
    }
    const from = this.state.status;
    const to = nextEpisodeStatus(from, event.type);
    if (to === null) {
      throw new InvalidTransitionError(from, event.type);
    }
    const last = this.lastEventAt;
    if (event.occurredAt.isBefore(last)) {
      throw new TemporalRegressionError(event.occurredAt.toString(), last.toString());
    }
    // Q26: la atención no puede comenzar antes de un escalamiento ya registrado (igual es válido).
    // Se rechaza sin mutar: el escalamiento es un hecho del episodio y no se corrige ni se retrotrae.
    const escalatedAt = this.state.escalation?.escalatedAt;
    if (
      event.type === 'inicio_atencion' &&
      escalatedAt !== undefined &&
      event.occurredAt.isBefore(escalatedAt)
    ) {
      throw new TemporalRegressionError(
        event.occurredAt.toString(),
        escalatedAt.toString(),
        'al escalamiento registrado del episodio',
      );
    }

    switch (event.type) {
      case 'triage':
        this.state.triagedAt = event.occurredAt;
        this.state.originalCategory = event.category;
        break;
      case 'inicio_atencion':
        this.state.careStartedAt = event.occurredAt;
        this.state.careBox = event.box;
        break;
      case 'alta':
      case 'hospitalizacion':
        this.state.closedAt = event.occurredAt;
        break;
      // `llegada` nunca llega aquí: la tabla de transiciones la rechaza sobre un episodio abierto.
    }
    this.state.status = to;
    return transitionOf(event, from, to);
  }

  /** Registra la evidencia de un escalamiento decidido por la política de VF-007. */
  recordEscalation(record: EscalationRecord): void {
    const { status, originalCategory, triagedAt, escalation } = this.state;
    if (status !== EpisodeStatus.WAITING_CARE || originalCategory === null || triagedAt === null) {
      throw new EscalationNotAllowedError(
        'solo se escala a pacientes triados que esperan atención.',
      );
    }
    if (escalation !== null) {
      throw new EscalationNotAllowedError(
        'el episodio ya fue escalado; no se acumulan escalamientos.',
      );
    }
    if (!record.fromCategory.equals(originalCategory)) {
      throw new EscalationNotAllowedError(
        'la categoría de origen debe ser la categoría original del triage.',
      );
    }
    if (!record.toCategory.equals(originalCategory.oneStepMoreUrgent())) {
      throw new EscalationNotAllowedError('el escalamiento sube exactamente una categoría.');
    }
    if (record.escalatedAt.isBefore(triagedAt)) {
      throw new EscalationNotAllowedError('no puede ocurrir antes del triage.');
    }
    if (record.waitingMinutes !== record.escalatedAt.minutesSince(triagedAt)) {
      throw new EscalationNotAllowedError(
        'la espera registrada no coincide con el tiempo desde el triage.',
      );
    }
    if (!(record.waitingMinutes > record.thresholdMinutes)) {
      throw new EscalationNotAllowedError(
        'la espera debe superar estrictamente el umbral registrado.',
      );
    }
    this.state.escalation = record;
  }

  get patientId(): PatientId {
    return this.state.patientId;
  }

  get status(): EpisodeStatus {
    return this.state.status;
  }

  get isClosed(): boolean {
    return isTerminalStatus(this.state.status);
  }

  get originalCategory(): TriageCategory | null {
    return this.state.originalCategory;
  }

  /** Categoría vigente tras escalamiento; `null` antes del triage. */
  get effectiveCategory(): TriageCategory | null {
    return this.state.escalation?.toCategory ?? this.state.originalCategory;
  }

  get escalation(): EscalationRecord | null {
    return this.state.escalation;
  }

  get triagedAt(): ClinicalTime | null {
    return this.state.triagedAt;
  }

  /** Instante del último evento aplicado (para detectar regresiones temporales). */
  get lastEventAt(): ClinicalTime {
    const s = this.state;
    return s.closedAt ?? s.careStartedAt ?? s.triagedAt ?? s.arrivedAt;
  }

  /**
   * Minutos desde el triage hasta el inicio de atención (R2). Si aún espera, se mide hasta `now`.
   * `now` viene de un reloj inyectado; el dominio nunca consulta la hora del sistema.
   */
  waitingMinutesAt(now: ClinicalTime): number {
    const { triagedAt, careStartedAt } = this.state;
    if (triagedAt === null) {
      throw new InvalidDurationError('el paciente aún no tiene triage; no hay espera que medir.');
    }
    return (careStartedAt ?? now).minutesSince(triagedAt);
  }

  toSnapshot(): PatientEpisodeSnapshot {
    return { ...this.state };
  }
}

function transitionOf(
  event: EmergencyEvent,
  from: EpisodeStatus | null,
  to: EpisodeStatus,
): StateTransition {
  return {
    patientId: event.patientId,
    eventId: event.eventId,
    eventType: event.type,
    from,
    to,
    at: event.occurredAt,
  };
}

const REQUIRED_FIELDS_BY_STATUS: Readonly<
  Record<EpisodeStatus, ReadonlyArray<keyof PatientEpisodeSnapshot>>
> = {
  AWAITING_TRIAGE: [],
  WAITING_CARE: ['triagedAt', 'originalCategory'],
  IN_CARE: ['triagedAt', 'originalCategory', 'careStartedAt', 'careBox'],
  DISCHARGED: ['triagedAt', 'originalCategory', 'careStartedAt', 'careBox', 'closedAt'],
  HOSPITALIZED: ['triagedAt', 'originalCategory', 'careStartedAt', 'careBox', 'closedAt'],
};

const OPTIONAL_LIFECYCLE_FIELDS: ReadonlyArray<keyof PatientEpisodeSnapshot> = [
  'triagedAt',
  'originalCategory',
  'careStartedAt',
  'careBox',
  'closedAt',
];

function assertSnapshotConsistency(snapshot: PatientEpisodeSnapshot): void {
  const required = REQUIRED_FIELDS_BY_STATUS[snapshot.status];
  if (required === undefined) {
    throw new InvalidEpisodeSnapshotError(`estado desconocido "${String(snapshot.status)}".`);
  }
  for (const field of OPTIONAL_LIFECYCLE_FIELDS) {
    const present = snapshot[field] !== null;
    if (present !== required.includes(field)) {
      throw new InvalidEpisodeSnapshotError(
        `el campo ${field} ${present ? 'no debe' : 'debe'} existir en el estado ${snapshot.status}.`,
      );
    }
  }
  const timeline = [
    snapshot.arrivedAt,
    snapshot.triagedAt,
    snapshot.careStartedAt,
    snapshot.closedAt,
  ].filter((t): t is ClinicalTime => t !== null);
  const regresses = timeline.some((t, i) => i > 0 && t.isBefore(timeline[i - 1] as ClinicalTime));
  if (regresses) {
    throw new InvalidEpisodeSnapshotError('las marcas de tiempo del ciclo de vida retroceden.');
  }
  if (snapshot.escalation !== null && snapshot.originalCategory === null) {
    throw new InvalidEpisodeSnapshotError('existe escalamiento sin categoría original.');
  }
  if (
    snapshot.escalation !== null &&
    snapshot.originalCategory !== null &&
    !snapshot.escalation.fromCategory.equals(snapshot.originalCategory)
  ) {
    throw new InvalidEpisodeSnapshotError('el escalamiento no parte de la categoría original.');
  }
  const escalatedAt = snapshot.escalation?.escalatedAt;
  if (
    escalatedAt !== undefined &&
    ((snapshot.triagedAt !== null && escalatedAt.isBefore(snapshot.triagedAt)) ||
      (snapshot.careStartedAt !== null && snapshot.careStartedAt.isBefore(escalatedAt)))
  ) {
    throw new InvalidEpisodeSnapshotError(
      'el escalamiento debe ocurrir entre el triage y el inicio de atención (Q26).',
    );
  }
}
