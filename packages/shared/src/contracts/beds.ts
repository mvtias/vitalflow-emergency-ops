import {
  isPlainObject,
  MAX_IDEMPOTENCY_KEY_LENGTH,
  MAX_IDENTIFIER_LENGTH,
  parseFailure,
  parseSuccess,
  validateIdentifier,
  type ParseIssue,
  type ParseResult,
} from './parse-result';

/**
 * Contrato del sistema de camas simulado (`sistema_camas_simulado.md`, oficial).
 * Lo comparten el simulador (`apps/beds-simulator`) y el conector de la API.
 */

/** `POST /asignar` — cuerpo de la solicitud. `clave` se repite idéntica en cada reintento. */
export interface AssignBedRequest {
  readonly paciente_id: string;
  readonly clave: string;
}

/** `POST /asignar` — respuesta exitosa. */
export interface AssignBedResponse {
  readonly paciente_id: string;
  readonly box: string;
}

/**
 * Una asignación listada por `GET /estado`.
 * El contrato oficial solo dice que el endpoint "lista las asignaciones hechas"; se reutiliza
 * la única forma oficial de asignación (`paciente_id` + `box`). Decisión técnica (ADR-005).
 */
export type BedAssignmentRecord = AssignBedResponse;

/** `GET /estado` — lista de asignaciones (forma elegida por VitalFlow, ver ADR-005). */
export type BedsStatusResponse = readonly BedAssignmentRecord[];

/** Parámetros oficiales del contrato y del conector. Fuente única para simulador y conector. */
export const BEDS_CONTRACT = {
  /** El simulador tarda entre 0 y 6 segundos. */
  minLatencyMs: 0,
  maxLatencyMs: 6000,
  /** Falla 1 de cada 5 veces. */
  failureRate: 1 / 5,
  failureHttpStatus: 503,
  /** Modo rápido recomendado: esperas divididas por 10. */
  fastModeDivisor: 10,
} as const;

export const BED_CONNECTOR_POLICY = {
  /** El conector espera como máximo 3 segundos por intento. */
  attemptTimeoutMs: 3000,
  /** Reintenta hasta 2 veces (3 intentos en total). */
  maxRetries: 2,
} as const;

export function parseAssignBedRequest(input: unknown): ParseResult<AssignBedRequest> {
  return parseTwoIdentifierObject(
    input,
    'paciente_id',
    'clave',
    'solicitud de asignación',
    MAX_IDEMPOTENCY_KEY_LENGTH,
  );
}

export function parseAssignBedResponse(input: unknown): ParseResult<AssignBedResponse> {
  return parseTwoIdentifierObject(input, 'paciente_id', 'box', 'respuesta de asignación');
}

export function parseBedsStatusResponse(input: unknown): ParseResult<BedsStatusResponse> {
  if (!Array.isArray(input)) {
    return parseFailure([
      {
        code: 'INVALID_TYPE',
        field: null,
        message: 'El estado debe ser una lista de asignaciones.',
      },
    ]);
  }
  const issues: ParseIssue[] = [];
  const items: BedAssignmentRecord[] = [];
  input.forEach((item: unknown, index) => {
    const result = parseAssignBedResponse(item);
    if (result.ok) {
      items.push(result.value);
    } else {
      result.issues.forEach((issue) =>
        issues.push({
          ...issue,
          field: `[${index}]${issue.field === null ? '' : `.${issue.field}`}`,
        }),
      );
    }
  });
  return issues.length > 0 ? parseFailure(issues) : parseSuccess(items);
}

function parseTwoIdentifierObject<A extends string, B extends string>(
  input: unknown,
  first: A,
  second: B,
  description: string,
  secondMaxLength = MAX_IDENTIFIER_LENGTH,
): ParseResult<Readonly<Record<A | B, string>>> {
  if (!isPlainObject(input)) {
    return parseFailure([
      { code: 'NOT_AN_OBJECT', field: null, message: `La ${description} debe ser un objeto JSON.` },
    ]);
  }
  const issues: ParseIssue[] = [];
  validateIdentifier(input[first], first, issues);
  validateIdentifier(input[second], second, issues, secondMaxLength);
  for (const field of Object.keys(input)) {
    if (field !== first && field !== second) {
      issues.push({
        code: 'UNKNOWN_FIELD',
        field,
        message: `El campo "${field}" no pertenece a la ${description}.`,
      });
    }
  }
  if (issues.length > 0) {
    return parseFailure(issues);
  }
  return parseSuccess({ [first]: input[first], [second]: input[second] } as Record<A | B, string>);
}
