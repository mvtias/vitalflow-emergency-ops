import { isValidFechaHora } from './fecha-hora';
import {
  isPlainObject,
  parseFailure,
  parseSuccess,
  validateIdentifier,
  type ParseIssue,
  type ParseResult,
} from './parse-result';

/**
 * Contrato de borde de `eventos.jsonl` (oficial). Los nombres de campo y valores se
 * conservan exactamente como en el archivo oficial; no se agregan campos.
 */

export const EVENT_TYPES = [
  'llegada',
  'triage',
  'inicio_atencion',
  'alta',
  'hospitalizacion',
] as const;

export type EventType = (typeof EVENT_TYPES)[number];

export const TRIAGE_CATEGORY_VALUES = [1, 2, 3, 4, 5] as const;

export type TriageCategoryValue = (typeof TRIAGE_CATEGORY_VALUES)[number];

interface EventRecordBase {
  readonly event_id: string;
  readonly paciente_id: string;
  readonly fecha_hora: string;
}

export interface ArrivalEventRecord extends EventRecordBase {
  readonly tipo: 'llegada';
}

export interface TriageEventRecord extends EventRecordBase {
  readonly tipo: 'triage';
  readonly categoria: TriageCategoryValue;
}

export interface CareStartEventRecord extends EventRecordBase {
  readonly tipo: 'inicio_atencion';
  readonly box: string;
}

export interface DischargeEventRecord extends EventRecordBase {
  readonly tipo: 'alta';
}

export interface HospitalizationEventRecord extends EventRecordBase {
  readonly tipo: 'hospitalizacion';
}

export type EmergencyEventRecord =
  | ArrivalEventRecord
  | TriageEventRecord
  | CareStartEventRecord
  | DischargeEventRecord
  | HospitalizationEventRecord;

const BASE_FIELDS = ['event_id', 'paciente_id', 'tipo', 'fecha_hora'] as const;

/** Campos adicionales que exige cada tipo según `LEEME.txt`. */
const EXTRA_FIELDS_BY_TYPE: Readonly<Record<EventType, readonly string[]>> = {
  llegada: [],
  triage: ['categoria'],
  inicio_atencion: ['box'],
  alta: [],
  hospitalizacion: [],
};

const KNOWN_FIELDS: ReadonlySet<string> = new Set<string>([...BASE_FIELDS, 'categoria', 'box']);

export function isEventType(value: unknown): value is EventType {
  return typeof value === 'string' && (EVENT_TYPES as readonly string[]).includes(value);
}

export function isTriageCategoryValue(value: unknown): value is TriageCategoryValue {
  return typeof value === 'number' && (TRIAGE_CATEGORY_VALUES as readonly number[]).includes(value);
}

/**
 * Valida estructuralmente un evento ya deserializado. Acumula todos los problemas.
 * Política estricta: campos desconocidos o impropios del tipo se rechazan
 * (p. ej. `categoria` en una `llegada`), para no aceptar silenciosamente datos ajenos al contrato.
 */
export function parseEmergencyEvent(input: unknown): ParseResult<EmergencyEventRecord> {
  if (!isPlainObject(input)) {
    return parseFailure([
      { code: 'NOT_AN_OBJECT', field: null, message: 'El evento debe ser un objeto JSON.' },
    ]);
  }

  const issues: ParseIssue[] = [];
  validateIdentifier(input['event_id'], 'event_id', issues);
  validateIdentifier(input['paciente_id'], 'paciente_id', issues);
  validateFechaHoraField(input['fecha_hora'], issues);

  const tipo = input['tipo'];
  if (tipo === undefined) {
    issues.push({ code: 'MISSING_FIELD', field: 'tipo', message: 'Falta el campo "tipo".' });
  } else if (!isEventType(tipo)) {
    issues.push({
      code: 'INVALID_VALUE',
      field: 'tipo',
      message: `"tipo" debe ser uno de: ${EVENT_TYPES.join(', ')}.`,
    });
  }

  const eventType = isEventType(tipo) ? tipo : null;
  validateFieldSet(input, eventType, issues);
  if (eventType === 'triage') {
    validateCategoria(input['categoria'], issues);
  }
  if (eventType === 'inicio_atencion') {
    validateIdentifier(input['box'], 'box', issues);
  }

  if (issues.length > 0) {
    return parseFailure(issues);
  }
  return parseSuccess(buildRecord(input, eventType as EventType));
}

/** Deserializa y valida una línea JSONL. Una línea con JSON inválido es un error estructural. */
export function parseEmergencyEventLine(line: string): ParseResult<EmergencyEventRecord> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return parseFailure([
      { code: 'INVALID_JSON', field: null, message: 'La línea no contiene JSON válido.' },
    ]);
  }
  return parseEmergencyEvent(parsed);
}

/**
 * Representación canónica (orden de campos fijo) de un evento válido.
 * Base de la huella para distinguir un duplicado idéntico de un `event_id`
 * reutilizado con contenido distinto (conflicto de idempotencia, VF-004).
 */
export function canonicalizeEmergencyEvent(record: EmergencyEventRecord): string {
  const ordered: Array<[string, string | number]> = [
    ['event_id', record.event_id],
    ['paciente_id', record.paciente_id],
    ['tipo', record.tipo],
    ['fecha_hora', record.fecha_hora],
  ];
  if (record.tipo === 'triage') {
    ordered.push(['categoria', record.categoria]);
  }
  if (record.tipo === 'inicio_atencion') {
    ordered.push(['box', record.box]);
  }
  return JSON.stringify(Object.fromEntries(ordered));
}

function validateFechaHoraField(value: unknown, issues: ParseIssue[]): void {
  if (value === undefined) {
    issues.push({
      code: 'MISSING_FIELD',
      field: 'fecha_hora',
      message: 'Falta el campo "fecha_hora".',
    });
  } else if (typeof value !== 'string') {
    issues.push({
      code: 'INVALID_TYPE',
      field: 'fecha_hora',
      message: '"fecha_hora" debe ser texto.',
    });
  } else if (!isValidFechaHora(value)) {
    issues.push({
      code: 'INVALID_VALUE',
      field: 'fecha_hora',
      message: '"fecha_hora" debe tener formato YYYY-MM-DDTHH:mm y ser una fecha válida.',
    });
  }
}

function validateCategoria(value: unknown, issues: ParseIssue[]): void {
  if (value === undefined) {
    issues.push({
      code: 'MISSING_FIELD',
      field: 'categoria',
      message: 'Un evento "triage" requiere "categoria".',
    });
  } else if (typeof value !== 'number') {
    issues.push({
      code: 'INVALID_TYPE',
      field: 'categoria',
      message: '"categoria" debe ser numérica.',
    });
  } else if (!isTriageCategoryValue(value)) {
    issues.push({
      code: 'INVALID_VALUE',
      field: 'categoria',
      message: '"categoria" debe ser un entero entre 1 y 5.',
    });
  }
}

function validateFieldSet(
  input: Record<string, unknown>,
  eventType: EventType | null,
  issues: ParseIssue[],
): void {
  const allowed = new Set<string>(BASE_FIELDS);
  if (eventType !== null) {
    EXTRA_FIELDS_BY_TYPE[eventType].forEach((field) => allowed.add(field));
  }
  for (const field of Object.keys(input)) {
    if (!KNOWN_FIELDS.has(field)) {
      issues.push({
        code: 'UNKNOWN_FIELD',
        field,
        message: `El campo "${field}" no pertenece al contrato de eventos.`,
      });
    } else if (eventType !== null && !allowed.has(field)) {
      issues.push({
        code: 'FIELD_NOT_ALLOWED',
        field,
        message: `El campo "${field}" no corresponde a un evento "${eventType}".`,
      });
    }
  }
}

function buildRecord(input: Record<string, unknown>, tipo: EventType): EmergencyEventRecord {
  const base = {
    event_id: input['event_id'] as string,
    paciente_id: input['paciente_id'] as string,
    fecha_hora: input['fecha_hora'] as string,
  };
  switch (tipo) {
    case 'triage':
      return { ...base, tipo, categoria: input['categoria'] as TriageCategoryValue };
    case 'inicio_atencion':
      return { ...base, tipo, box: input['box'] as string };
    default:
      return { ...base, tipo };
  }
}
