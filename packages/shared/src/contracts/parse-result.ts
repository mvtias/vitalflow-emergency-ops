/**
 * Resultado de parsing en los bordes del sistema.
 *
 * Los parsers de contratos no lanzan excepciones: devuelven todos los problemas
 * estructurales detectados para que el llamador pueda informar el rechazo
 * (R1: validación estructural explícita y separada de la validación de estado).
 */

export type ParseIssueCode =
  | 'INVALID_JSON'
  | 'NOT_AN_OBJECT'
  | 'MISSING_FIELD'
  | 'INVALID_TYPE'
  | 'INVALID_VALUE'
  | 'UNKNOWN_FIELD'
  | 'FIELD_NOT_ALLOWED';

export interface ParseIssue {
  readonly code: ParseIssueCode;
  /** Ruta del campo afectado (`categoria`, `objetivo.C3`, `[2].box`) o `null` si aplica al documento. */
  readonly field: string | null;
  readonly message: string;
}

export type ParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issues: readonly ParseIssue[] };

export function parseSuccess<T>(value: T): ParseResult<T> {
  return { ok: true, value };
}

export function parseFailure<T>(issues: readonly ParseIssue[]): ParseResult<T> {
  return { ok: false, issues };
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Longitud máxima defensiva para identificadores de borde (decisión técnica, no oficial). */
export const MAX_IDENTIFIER_LENGTH = 64;

/**
 * Longitud máxima de la `clave` de idempotencia de camas. Mayor que la de los identificadores
 * porque la clave se deriva de un `paciente_id` más un prefijo (decisión técnica, no oficial).
 */
export const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

const IDENTIFIER_PATTERN = /^\S+$/;

/** Texto no vacío, sin espacios en blanco y de largo acotado. */
export function isValidIdentifier(value: string, maxLength = MAX_IDENTIFIER_LENGTH): boolean {
  return IDENTIFIER_PATTERN.test(value) && value.length <= maxLength;
}

/**
 * Valida un identificador de texto (`event_id`, `paciente_id`, `box`, `clave`).
 * Los archivos oficiales no fijan un formato; solo se exige texto no vacío,
 * sin espacios y de largo acotado.
 */
export function validateIdentifier(
  value: unknown,
  field: string,
  issues: ParseIssue[],
  maxLength = MAX_IDENTIFIER_LENGTH,
): value is string {
  if (value === undefined) {
    issues.push({
      code: 'MISSING_FIELD',
      field,
      message: `Falta el campo obligatorio "${field}".`,
    });
    return false;
  }
  if (typeof value !== 'string') {
    issues.push({ code: 'INVALID_TYPE', field, message: `"${field}" debe ser texto.` });
    return false;
  }
  if (!isValidIdentifier(value, maxLength)) {
    issues.push({
      code: 'INVALID_VALUE',
      field,
      message: `"${field}" debe ser texto no vacío, sin espacios y de hasta ${maxLength} caracteres.`,
    });
    return false;
  }
  return true;
}
