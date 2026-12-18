export interface AppConfig {
  nodeEnv: string;
  port: number;
  apiPrefix: string;
  logLevel: string;
  serviceName: string;
  databaseUrl: string;
  bedsSimulatorUrl: string;
  /** Ruta a `tiempos_objetivo.json`; vacía = autodetección en `data/official/` o valores de demo. */
  targetTimesFile: string;
  /** Intervalo base (ms) del worker de recuperación de `PENDING_BOX`. `0` desactiva el worker. */
  bedRecoveryIntervalMs: number;
  /** Tope de backoff exponencial (ms) del worker cuando el sistema de camas sigue caído. */
  bedRecoveryMaxBackoffMs: number;
}

export default (): AppConfig => {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const defaultRecoveryMs = nodeEnv === 'test' ? 0 : 30_000;
  return {
    nodeEnv,
    port: Number.parseInt(process.env.PORT ?? '3000', 10),
    apiPrefix: process.env.API_PREFIX ?? 'api',
    logLevel: process.env.LOG_LEVEL ?? 'info',
    serviceName: process.env.SERVICE_NAME ?? 'vitalflow-api',
    databaseUrl: process.env.DATABASE_URL ?? '',
    bedsSimulatorUrl: process.env.BEDS_SIMULATOR_URL ?? 'http://localhost:3001',
    targetTimesFile: process.env.TARGET_TIMES_FILE ?? '',
    bedRecoveryIntervalMs: Number.parseInt(
      process.env.BED_RECOVERY_INTERVAL_MS ?? String(defaultRecoveryMs),
      10,
    ),
    bedRecoveryMaxBackoffMs: Number.parseInt(
      process.env.BED_RECOVERY_MAX_BACKOFF_MS ?? '300000',
      10,
    ),
  };
};
