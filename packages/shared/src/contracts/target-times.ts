import {
  isPlainObject,
  parseFailure,
  parseSuccess,
  type ParseIssue,
  type ParseResult,
} from './parse-result';

/**
 * Contrato de `tiempos_objetivo.json` (oficial): minutos máximos desde el triage
 * hasta el inicio de atención, por categoría. Es la única fuente de estos valores:
 * el código no debe duplicarlos como constantes.
 */

export const TARGET_TIME_CATEGORY_KEYS = ['C1', 'C2', 'C3', 'C4', 'C5'] as const;

export type TargetTimeCategoryKey = (typeof TARGET_TIME_CATEGORY_KEYS)[number];

export interface TargetTimesConfig {
  readonly unidad: string;
  readonly objetivo: Readonly<Record<TargetTimeCategoryKey, number>>;
  readonly nota?: string;
}

const ALLOWED_TOP_LEVEL = new Set(['unidad', 'objetivo', 'nota']);

export function parseTargetTimesConfig(input: unknown): ParseResult<TargetTimesConfig> {
  if (!isPlainObject(input)) {
    return parseFailure([
      { code: 'NOT_AN_OBJECT', field: null, message: 'La configuración debe ser un objeto JSON.' },
    ]);
  }
  const issues: ParseIssue[] = [];

  for (const field of Object.keys(input)) {
    if (!ALLOWED_TOP_LEVEL.has(field)) {
      issues.push({
        code: 'UNKNOWN_FIELD',
        field,
        message: `El campo "${field}" no pertenece al contrato de tiempos objetivo.`,
      });
    }
  }

  const unidad = input['unidad'];
  if (unidad === undefined) {
    issues.push({ code: 'MISSING_FIELD', field: 'unidad', message: 'Falta el campo "unidad".' });
  } else if (typeof unidad !== 'string') {
    issues.push({ code: 'INVALID_TYPE', field: 'unidad', message: '"unidad" debe ser texto.' });
  }

  const nota = input['nota'];
  if (nota !== undefined && typeof nota !== 'string') {
    issues.push({ code: 'INVALID_TYPE', field: 'nota', message: '"nota" debe ser texto.' });
  }

  const objetivo = input['objetivo'];
  if (objetivo === undefined) {
    issues.push({
      code: 'MISSING_FIELD',
      field: 'objetivo',
      message: 'Falta el campo "objetivo".',
    });
  } else if (!isPlainObject(objetivo)) {
    issues.push({
      code: 'INVALID_TYPE',
      field: 'objetivo',
      message: '"objetivo" debe ser un objeto.',
    });
  } else {
    validateObjetivo(objetivo, issues);
  }

  if (issues.length > 0) {
    return parseFailure(issues);
  }
  const value: TargetTimesConfig = {
    unidad: unidad as string,
    objetivo: objetivo as Record<TargetTimeCategoryKey, number>,
    ...(nota === undefined ? {} : { nota: nota as string }),
  };
  return parseSuccess(value);
}

function validateObjetivo(objetivo: Record<string, unknown>, issues: ParseIssue[]): void {
  for (const key of TARGET_TIME_CATEGORY_KEYS) {
    const minutes = objetivo[key];
    const field = `objetivo.${key}`;
    if (minutes === undefined) {
      issues.push({ code: 'MISSING_FIELD', field, message: `Falta el tiempo objetivo de ${key}.` });
    } else if (typeof minutes !== 'number') {
      issues.push({
        code: 'INVALID_TYPE',
        field,
        message: `El objetivo de ${key} debe ser numérico.`,
      });
    } else if (!Number.isSafeInteger(minutes) || minutes < 0) {
      issues.push({
        code: 'INVALID_VALUE',
        field,
        message: `El objetivo de ${key} debe ser un entero de minutos mayor o igual a 0.`,
      });
    }
  }
  for (const key of Object.keys(objetivo)) {
    if (!(TARGET_TIME_CATEGORY_KEYS as readonly string[]).includes(key)) {
      issues.push({
        code: 'UNKNOWN_FIELD',
        field: `objetivo.${key}`,
        message: `"${key}" no es una categoría válida (C1 a C5).`,
      });
    }
  }
}
