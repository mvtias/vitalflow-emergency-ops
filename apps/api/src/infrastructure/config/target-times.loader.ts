import { readFileSync } from 'node:fs';
import { parseTargetTimesConfig } from '@vitalflow/shared';
import { TargetTimePolicy } from '../../domain/policies/target-time-policy';

/**
 * Carga `tiempos_objetivo.json` desde la ruta indicada por el llamador (configuración), lo valida
 * con el contrato oficial y construye la política. No hay rutas ni valores por defecto en código.
 */
export function loadTargetTimePolicy(filePath: string): TargetTimePolicy {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new TargetTimesConfigError(
      `no se pudo leer ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const parsed = parseTargetTimesConfig(raw);
  if (!parsed.ok) {
    throw new TargetTimesConfigError(
      parsed.issues.map((issue) => `${issue.code}:${issue.field ?? '-'}`).join(', '),
    );
  }
  return TargetTimePolicy.fromConfig(parsed.value);
}

export class TargetTimesConfigError extends Error {
  constructor(detail: string) {
    super(`Configuración de tiempos objetivo inválida: ${detail}`);
    this.name = 'TargetTimesConfigError';
  }
}
