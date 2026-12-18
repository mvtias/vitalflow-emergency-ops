import type { AppConfig } from './configuration';

function requireNonEmpty(name: string, value: string | undefined): string {
  if (!value || value.trim().length === 0) {
    throw new Error(`La variable de entorno ${name} es obligatoria`);
  }
  return value;
}

function parsePort(name: string, value: string | undefined, fallback: number): number {
  const raw = value ?? String(fallback);
  const port = Number.parseInt(raw, 10);
  if (Number.isNaN(port) || port < 1 || port > 65535) {
    throw new Error(`La variable de entorno ${name} debe ser un puerto TCP válido`);
  }
  return port;
}

function parseNonNegativeInt(name: string, value: string | undefined, fallback: number): number {
  const raw = value ?? String(fallback);
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed) || parsed < 0) {
    throw new Error(`La variable de entorno ${name} debe ser un entero mayor o igual a 0`);
  }
  return parsed;
}

/**
 * Valida el entorno del proceso en el bootstrap.
 * Sin librerías de esquema de terceros (YAGNI).
 */
export function validateEnv(config: Record<string, unknown>): AppConfig {
  const nodeEnv = String(config.NODE_ENV ?? process.env.NODE_ENV ?? 'development');
  const allowedEnvs = new Set(['development', 'test', 'production']);
  if (!allowedEnvs.has(nodeEnv)) {
    throw new Error(`NODE_ENV debe ser uno de: ${[...allowedEnvs].join(', ')}`);
  }

  const databaseUrl = requireNonEmpty(
    'DATABASE_URL',
    (config.DATABASE_URL as string | undefined) ?? process.env.DATABASE_URL,
  );

  if (!databaseUrl.startsWith('postgresql://') && !databaseUrl.startsWith('postgres://')) {
    throw new Error('DATABASE_URL debe ser una cadena de conexión PostgreSQL');
  }

  return {
    nodeEnv,
    port: parsePort('PORT', (config.PORT as string | undefined) ?? process.env.PORT, 3000),
    apiPrefix: String(config.API_PREFIX ?? process.env.API_PREFIX ?? 'api'),
    logLevel: String(config.LOG_LEVEL ?? process.env.LOG_LEVEL ?? 'info'),
    serviceName: String(config.SERVICE_NAME ?? process.env.SERVICE_NAME ?? 'vitalflow-api'),
    databaseUrl,
    bedsSimulatorUrl: String(
      config.BEDS_SIMULATOR_URL ?? process.env.BEDS_SIMULATOR_URL ?? 'http://localhost:3001',
    ),
    targetTimesFile: String(config.TARGET_TIMES_FILE ?? process.env.TARGET_TIMES_FILE ?? ''),
    bedRecoveryIntervalMs: parseNonNegativeInt(
      'BED_RECOVERY_INTERVAL_MS',
      (config.BED_RECOVERY_INTERVAL_MS as string | undefined) ??
        process.env.BED_RECOVERY_INTERVAL_MS,
      nodeEnv === 'test' ? 0 : 30_000,
    ),
    bedRecoveryMaxBackoffMs: parseNonNegativeInt(
      'BED_RECOVERY_MAX_BACKOFF_MS',
      (config.BED_RECOVERY_MAX_BACKOFF_MS as string | undefined) ??
        process.env.BED_RECOVERY_MAX_BACKOFF_MS,
      300_000,
    ),
  };
}
