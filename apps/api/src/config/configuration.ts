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
}

export default (): AppConfig => ({
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number.parseInt(process.env.PORT ?? '3000', 10),
  apiPrefix: process.env.API_PREFIX ?? 'api',
  logLevel: process.env.LOG_LEVEL ?? 'info',
  serviceName: process.env.SERVICE_NAME ?? 'vitalflow-api',
  databaseUrl: process.env.DATABASE_URL ?? '',
  bedsSimulatorUrl: process.env.BEDS_SIMULATOR_URL ?? 'http://localhost:3001',
  targetTimesFile: process.env.TARGET_TIMES_FILE ?? '',
});
