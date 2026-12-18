/**
 * Errores de dominio. Cada uno lleva un `code` estable (para métricas, auditoría y
 * respuestas HTTP) y un mensaje funcional en español.
 *
 * Taxonomía de rechazo de eventos (R1):
 * - Estructural: lo detectan los parsers de `@vitalflow/shared` antes de llegar al dominio.
 * - De estado: `InvalidTransitionError`, `TemporalRegressionError`.
 * - De idempotencia: un `event_id` repetido con contenido distinto (ver puerto `ProcessedEventStore`).
 */

export const DOMAIN_ERROR_CODES = [
  'INVALID_IDENTIFIER',
  'INVALID_TIMESTAMP',
  'INVALID_CATEGORY',
  'INVALID_DURATION',
  'INVALID_TRANSITION',
  'TEMPORAL_REGRESSION',
  'ESCALATION_NOT_ALLOWED',
  'PATIENT_MISMATCH',
  'INVALID_EPISODE_SNAPSHOT',
  'INVALID_BED_ASSIGNMENT_RECORD',
] as const;

export type DomainErrorCode = (typeof DOMAIN_ERROR_CODES)[number];

/** Valida un código leído desde fuera del dominio (por ejemplo, desde la base de datos). */
export function isDomainErrorCode(value: unknown): value is DomainErrorCode {
  return typeof value === 'string' && (DOMAIN_ERROR_CODES as readonly string[]).includes(value);
}

export abstract class DomainError extends Error {
  abstract readonly code: DomainErrorCode;

  protected constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class InvalidIdentifierError extends DomainError {
  readonly code = 'INVALID_IDENTIFIER';

  constructor(kind: string, value: string) {
    super(`Identificador de ${kind} inválido: "${value}".`);
  }
}

export class InvalidTimestampError extends DomainError {
  readonly code = 'INVALID_TIMESTAMP';

  constructor(value: string) {
    super(`Fecha y hora inválida: "${value}". Se espera YYYY-MM-DDTHH:mm.`);
  }
}

export class InvalidCategoryError extends DomainError {
  readonly code = 'INVALID_CATEGORY';

  constructor(detail: string) {
    super(detail);
  }
}

export class InvalidDurationError extends DomainError {
  readonly code = 'INVALID_DURATION';

  constructor(detail: string) {
    super(detail);
  }
}

export class InvalidTransitionError extends DomainError {
  readonly code = 'INVALID_TRANSITION';

  constructor(
    readonly currentStatus: string | null,
    readonly eventType: string,
  ) {
    super(
      currentStatus === null
        ? `Evento "${eventType}" rechazado: el paciente no tiene un episodio abierto (falta la llegada).`
        : `Evento "${eventType}" rechazado: no es válido en el estado ${currentStatus}.`,
    );
  }
}

export class TemporalRegressionError extends DomainError {
  readonly code = 'TEMPORAL_REGRESSION';

  constructor(
    eventTime: string,
    lastEventTime: string,
    reference = 'al último evento aplicado del episodio',
  ) {
    super(
      `Evento rechazado: su fecha_hora (${eventTime}) es anterior ${reference} (${lastEventTime}).`,
    );
  }
}

export class EscalationNotAllowedError extends DomainError {
  readonly code = 'ESCALATION_NOT_ALLOWED';

  constructor(detail: string) {
    super(`Escalamiento no permitido: ${detail}`);
  }
}

export class PatientMismatchError extends DomainError {
  readonly code = 'PATIENT_MISMATCH';

  constructor(episodePatient: string, eventPatient: string) {
    super(
      `El evento del paciente ${eventPatient} no corresponde al episodio de ${episodePatient}.`,
    );
  }
}

export class InvalidEpisodeSnapshotError extends DomainError {
  readonly code = 'INVALID_EPISODE_SNAPSHOT';

  constructor(detail: string) {
    super(`Instantánea de episodio inconsistente: ${detail}`);
  }
}
