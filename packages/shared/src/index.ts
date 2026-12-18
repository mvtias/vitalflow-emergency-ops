/**
 * Contratos compartidos de VitalFlow.
 * Derivados de los archivos oficiales locales (`data/official/`, no versionados):
 * los nombres de campo oficiales se conservan sin traducir ni agregar campos.
 */

export const SHARED_PACKAGE_NAME = '@vitalflow/shared' as const;

export interface HealthStatus {
  status: 'ok' | 'degraded' | 'error';
  service: string;
  timestamp: string;
}

export * from './contracts/parse-result';
export * from './contracts/fecha-hora';
export * from './contracts/emergency-event';
export * from './contracts/target-times';
export * from './contracts/beds';
export * from './contracts/acceptance-examples';
