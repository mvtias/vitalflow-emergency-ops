import { BEDS_CONTRACT } from '@vitalflow/shared';

export interface BedsSimulatorConfig {
  readonly host: string;
  readonly port: number;
  readonly seed: string;
  readonly fastMode: boolean;
  readonly minLatencyMs: number;
  readonly maxLatencyMs: number;
  readonly failureRate: number;
  readonly failureHttpStatus: number;
  readonly fastModeDivisor: number;
}

export class SimulatorConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SimulatorConfigError';
  }
}

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 3001;
const DEFAULT_SEED = 'vitalflow-beds-default';

export function loadSimulatorConfig(env: NodeJS.ProcessEnv = process.env): BedsSimulatorConfig {
  const rawHost = env.BEDS_SIMULATOR_HOST?.trim();
  const host = rawHost !== undefined && rawHost.length > 0 ? rawHost : DEFAULT_HOST;
  const port = parsePort(env.BEDS_SIMULATOR_PORT);
  const fastMode = parseBoolean(env.BEDS_SIMULATOR_FAST_MODE, 'BEDS_SIMULATOR_FAST_MODE', false);
  const rawSeed = env.BEDS_SIMULATOR_SEED?.trim();
  const seed = rawSeed !== undefined && rawSeed.length > 0 ? rawSeed : DEFAULT_SEED;

  return {
    host,
    port,
    seed,
    fastMode,
    minLatencyMs: BEDS_CONTRACT.minLatencyMs,
    maxLatencyMs: BEDS_CONTRACT.maxLatencyMs,
    failureRate: BEDS_CONTRACT.failureRate,
    failureHttpStatus: BEDS_CONTRACT.failureHttpStatus,
    fastModeDivisor: BEDS_CONTRACT.fastModeDivisor,
  };
}

function parsePort(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') {
    return DEFAULT_PORT;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new SimulatorConfigError(
      `BEDS_SIMULATOR_PORT debe ser un entero entre 0 y 65535; se recibió "${raw}".`,
    );
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (parsed < 0 || parsed > 65535) {
    throw new SimulatorConfigError(
      `BEDS_SIMULATOR_PORT fuera de rango (0–65535): se recibió ${parsed}.`,
    );
  }
  return parsed;
}

function parseBoolean(raw: string | undefined, envName: string, defaultValue: boolean): boolean {
  if (raw === undefined || raw.trim() === '') {
    return defaultValue;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') {
    return true;
  }
  if (normalized === 'false' || normalized === '0') {
    return false;
  }
  throw new SimulatorConfigError(`${envName} debe ser true/false o 1/0; se recibió "${raw}".`);
}
