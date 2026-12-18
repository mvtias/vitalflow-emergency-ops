import { BEDS_CONTRACT } from '@vitalflow/shared';
import { loadSimulatorConfig, SimulatorConfigError } from './config';

describe('Configuración del simulador de camas (config)', () => {
  it('usa valores por defecto y las constantes oficiales de BEDS_CONTRACT', () => {
    const config = loadSimulatorConfig({});
    expect(config).toEqual({
      host: '127.0.0.1',
      port: 3001,
      seed: 'vitalflow-beds-default',
      fastMode: false,
      minLatencyMs: BEDS_CONTRACT.minLatencyMs,
      maxLatencyMs: BEDS_CONTRACT.maxLatencyMs,
      failureRate: BEDS_CONTRACT.failureRate,
      failureHttpStatus: BEDS_CONTRACT.failureHttpStatus,
      fastModeDivisor: BEDS_CONTRACT.fastModeDivisor,
    });
  });

  it('lee puerto, host, semilla y modo rápido desde variables de entorno', () => {
    const config = loadSimulatorConfig({
      BEDS_SIMULATOR_HOST: '0.0.0.0',
      BEDS_SIMULATOR_PORT: '0',
      BEDS_SIMULATOR_SEED: 'prueba-determinista',
      BEDS_SIMULATOR_FAST_MODE: 'true',
    });
    expect(config.host).toBe('0.0.0.0');
    expect(config.port).toBe(0);
    expect(config.seed).toBe('prueba-determinista');
    expect(config.fastMode).toBe(true);

    expect(loadSimulatorConfig({ BEDS_SIMULATOR_FAST_MODE: '1' }).fastMode).toBe(true);
    expect(loadSimulatorConfig({ BEDS_SIMULATOR_FAST_MODE: '0' }).fastMode).toBe(false);
    expect(loadSimulatorConfig({ BEDS_SIMULATOR_FAST_MODE: 'false' }).fastMode).toBe(false);
  });

  it('rechaza valores inválidos de puerto o modo rápido', () => {
    expect(() => loadSimulatorConfig({ BEDS_SIMULATOR_PORT: 'abc' })).toThrow(SimulatorConfigError);
    expect(() => loadSimulatorConfig({ BEDS_SIMULATOR_PORT: '70000' })).toThrow(
      SimulatorConfigError,
    );
    expect(() => loadSimulatorConfig({ BEDS_SIMULATOR_PORT: '-1' })).toThrow(SimulatorConfigError);
    expect(() => loadSimulatorConfig({ BEDS_SIMULATOR_FAST_MODE: 'si' })).toThrow(
      SimulatorConfigError,
    );
  });
});
