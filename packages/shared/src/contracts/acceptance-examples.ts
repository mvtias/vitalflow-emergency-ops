import { isTriageCategoryValue, type TriageCategoryValue } from './emergency-event';
import { isValidFechaHora } from './fecha-hora';
import {
  isPlainObject,
  parseFailure,
  parseSuccess,
  type ParseIssue,
  type ParseResult,
} from './parse-result';

/**
 * Forma de `ejemplos_aceptacion.json` (oficial). Se usa para cargar las expectativas en las
 * pruebas de aceptación locales (VF-015) sin recodificarlas. `nota` es informativa y opcional.
 */

export interface ExpectedQueueItem {
  readonly paciente_id: string;
  readonly categoria_efectiva: TriageCategoryValue;
  readonly escalada: boolean;
  /** Presente en `criterios_1_y_2`; ausente en `dia_completo`. */
  readonly motivo?: string | null;
}

export interface QueueAtCutoffExample {
  readonly corte: string;
  readonly nota?: string;
  readonly cola_esperada: readonly ExpectedQueueItem[];
}

export interface FullDayExample {
  readonly fecha_referencia: string;
  readonly corte: string;
  readonly nota?: string;
  readonly eventos_hasta_el_corte: number;
  readonly duplicados_ignorados: number;
  readonly rechazados: readonly string[];
  readonly cola_esperada: readonly ExpectedQueueItem[];
  readonly alertas_saturacion_a_lo_largo_del_dia: readonly string[];
}

export interface AcceptanceExamples {
  readonly criterios_1_y_2: QueueAtCutoffExample;
  readonly dia_completo: FullDayExample;
}

export function parseAcceptanceExamples(input: unknown): ParseResult<AcceptanceExamples> {
  const issues: ParseIssue[] = [];
  if (!isPlainObject(input)) {
    return parseFailure([
      { code: 'NOT_AN_OBJECT', field: null, message: 'Los ejemplos deben ser un objeto JSON.' },
    ]);
  }
  rejectUnknownFields(input, ROOT_FIELDS, '', issues);
  const criterios = expectObject(input, 'criterios_1_y_2', '', issues);
  if (criterios !== null) {
    rejectUnknownFields(criterios, CUTOFF_FIELDS, 'criterios_1_y_2.', issues);
    expectFechaHora(criterios, 'corte', 'criterios_1_y_2.', issues);
    expectOptionalString(criterios, 'nota', 'criterios_1_y_2.', issues);
    expectQueue(criterios, 'criterios_1_y_2.', issues);
  }
  const dia = expectObject(input, 'dia_completo', '', issues);
  if (dia !== null) {
    const prefix = 'dia_completo.';
    rejectUnknownFields(dia, FULL_DAY_FIELDS, prefix, issues);
    expectString(dia, 'fecha_referencia', prefix, issues);
    expectOptionalString(dia, 'nota', prefix, issues);
    expectFechaHora(dia, 'corte', prefix, issues);
    expectCount(dia, 'eventos_hasta_el_corte', prefix, issues);
    expectCount(dia, 'duplicados_ignorados', prefix, issues);
    expectStringList(dia, 'rechazados', prefix, issues, false);
    expectQueue(dia, prefix, issues);
    expectStringList(dia, 'alertas_saturacion_a_lo_largo_del_dia', prefix, issues, true);
  }
  return issues.length > 0
    ? parseFailure(issues)
    : parseSuccess(normalize(input as unknown as AcceptanceExamples));
}

const ROOT_FIELDS = new Set(['criterios_1_y_2', 'dia_completo']);
const CUTOFF_FIELDS = new Set(['corte', 'nota', 'cola_esperada']);
const FULL_DAY_FIELDS = new Set([
  'fecha_referencia',
  'corte',
  'nota',
  'eventos_hasta_el_corte',
  'duplicados_ignorados',
  'rechazados',
  'cola_esperada',
  'alertas_saturacion_a_lo_largo_del_dia',
]);
const QUEUE_ITEM_FIELDS = new Set(['paciente_id', 'categoria_efectiva', 'escalada', 'motivo']);

/** M2 (VF-015): igual que los contratos operacionales, un campo fuera del contrato se rechaza. */
function rejectUnknownFields(
  source: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  prefix: string,
  issues: ParseIssue[],
): void {
  for (const key of Object.keys(source)) {
    if (!allowed.has(key)) {
      issues.push({
        code: 'UNKNOWN_FIELD',
        field: `${prefix}${key}`,
        message: `El campo "${prefix}${key}" no pertenece al contrato de ejemplos de aceptación.`,
      });
    }
  }
}

function expectOptionalString(
  source: Record<string, unknown>,
  key: string,
  prefix: string,
  issues: ParseIssue[],
): void {
  if (source[key] !== undefined && typeof source[key] !== 'string') {
    issues.push({
      code: 'INVALID_TYPE',
      field: `${prefix}${key}`,
      message: `"${prefix}${key}" debe ser texto si está presente.`,
    });
  }
}

/** M2 (VF-015): devuelve una copia construida solo con los campos del contrato, no la entrada. */
function normalize(input: AcceptanceExamples): AcceptanceExamples {
  const queue = (items: readonly ExpectedQueueItem[]): ExpectedQueueItem[] =>
    items.map((item) => ({
      paciente_id: item.paciente_id,
      categoria_efectiva: item.categoria_efectiva,
      escalada: item.escalada,
      ...(item.motivo === undefined ? {} : { motivo: item.motivo }),
    }));
  const { criterios_1_y_2: criterios, dia_completo: dia } = input;
  return {
    criterios_1_y_2: {
      corte: criterios.corte,
      ...(criterios.nota === undefined ? {} : { nota: criterios.nota }),
      cola_esperada: queue(criterios.cola_esperada),
    },
    dia_completo: {
      fecha_referencia: dia.fecha_referencia,
      corte: dia.corte,
      ...(dia.nota === undefined ? {} : { nota: dia.nota }),
      eventos_hasta_el_corte: dia.eventos_hasta_el_corte,
      duplicados_ignorados: dia.duplicados_ignorados,
      rechazados: [...dia.rechazados],
      cola_esperada: queue(dia.cola_esperada),
      alertas_saturacion_a_lo_largo_del_dia: [...dia.alertas_saturacion_a_lo_largo_del_dia],
    },
  };
}

function expectObject(
  source: Record<string, unknown>,
  key: string,
  prefix: string,
  issues: ParseIssue[],
): Record<string, unknown> | null {
  const value = source[key];
  if (!isPlainObject(value)) {
    issues.push({
      code: value === undefined ? 'MISSING_FIELD' : 'INVALID_TYPE',
      field: `${prefix}${key}`,
      message: `"${prefix}${key}" debe ser un objeto.`,
    });
    return null;
  }
  return value;
}

function expectString(
  source: Record<string, unknown>,
  key: string,
  prefix: string,
  issues: ParseIssue[],
): void {
  if (typeof source[key] !== 'string') {
    issues.push({
      code: source[key] === undefined ? 'MISSING_FIELD' : 'INVALID_TYPE',
      field: `${prefix}${key}`,
      message: `"${prefix}${key}" debe ser texto.`,
    });
  }
}

function expectFechaHora(
  source: Record<string, unknown>,
  key: string,
  prefix: string,
  issues: ParseIssue[],
): void {
  if (!isValidFechaHora(source[key])) {
    issues.push({
      code: source[key] === undefined ? 'MISSING_FIELD' : 'INVALID_VALUE',
      field: `${prefix}${key}`,
      message: `"${prefix}${key}" debe tener formato YYYY-MM-DDTHH:mm.`,
    });
  }
}

function expectCount(
  source: Record<string, unknown>,
  key: string,
  prefix: string,
  issues: ParseIssue[],
): void {
  const value = source[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    issues.push({
      code: value === undefined ? 'MISSING_FIELD' : 'INVALID_VALUE',
      field: `${prefix}${key}`,
      message: `"${prefix}${key}" debe ser un entero mayor o igual a 0.`,
    });
  }
}

function expectStringList(
  source: Record<string, unknown>,
  key: string,
  prefix: string,
  issues: ParseIssue[],
  asFechaHora: boolean,
): void {
  const value = source[key];
  const valid =
    Array.isArray(value) &&
    value.every((item: unknown) =>
      asFechaHora ? isValidFechaHora(item) : typeof item === 'string',
    );
  if (!valid) {
    issues.push({
      code: value === undefined ? 'MISSING_FIELD' : 'INVALID_VALUE',
      field: `${prefix}${key}`,
      message: asFechaHora
        ? `"${prefix}${key}" debe ser una lista de fechas YYYY-MM-DDTHH:mm.`
        : `"${prefix}${key}" debe ser una lista de textos.`,
    });
  }
}

function expectQueue(source: Record<string, unknown>, prefix: string, issues: ParseIssue[]): void {
  const queue = source['cola_esperada'];
  const field = `${prefix}cola_esperada`;
  if (!Array.isArray(queue)) {
    issues.push({
      code: queue === undefined ? 'MISSING_FIELD' : 'INVALID_TYPE',
      field,
      message: `"${field}" debe ser una lista.`,
    });
    return;
  }
  queue.forEach((item: unknown, index) => {
    const itemField = `${field}[${index}]`;
    if (isPlainObject(item)) {
      rejectUnknownFields(item, QUEUE_ITEM_FIELDS, `${itemField}.`, issues);
    }
    const valid =
      isPlainObject(item) &&
      typeof item['paciente_id'] === 'string' &&
      isTriageCategoryValue(item['categoria_efectiva']) &&
      typeof item['escalada'] === 'boolean' &&
      (item['motivo'] === undefined ||
        item['motivo'] === null ||
        typeof item['motivo'] === 'string');
    if (!valid) {
      issues.push({
        code: 'INVALID_VALUE',
        field: itemField,
        message: `"${itemField}" debe tener paciente_id, categoria_efectiva (1-5), escalada y motivo opcional.`,
      });
    }
  });
}
