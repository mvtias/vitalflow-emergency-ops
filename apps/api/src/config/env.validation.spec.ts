import { validateEnv } from './env.validation';

describe('validateEnv', () => {
  const base = {
    NODE_ENV: 'test',
    PORT: '3000',
    API_PREFIX: 'api',
    LOG_LEVEL: 'info',
    SERVICE_NAME: 'vitalflow-api',
    DATABASE_URL: 'postgresql://vitalflow:vitalflow@localhost:5432/vitalflow',
    BEDS_SIMULATOR_URL: 'http://localhost:3001',
  };

  it('acepta una configuración válida', () => {
    const result = validateEnv(base);
    expect(result.port).toBe(3000);
    expect(result.databaseUrl).toContain('postgresql://');
  });

  it('rechaza DATABASE_URL ausente', () => {
    expect(() => validateEnv({ ...base, DATABASE_URL: '' })).toThrow(/DATABASE_URL/);
  });

  it('rechaza NODE_ENV inválido', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
  });
});
