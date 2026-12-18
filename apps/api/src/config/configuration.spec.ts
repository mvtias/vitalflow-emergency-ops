import configuration from './configuration';

describe('configuration', () => {
  const original = { ...process.env };

  afterEach(() => {
    process.env = { ...original };
  });

  it('devuelve valores por defecto cuando faltan variables opcionales', () => {
    delete process.env.NODE_ENV;
    delete process.env.PORT;
    delete process.env.API_PREFIX;
    delete process.env.LOG_LEVEL;
    delete process.env.SERVICE_NAME;
    delete process.env.DATABASE_URL;
    delete process.env.BEDS_SIMULATOR_URL;

    const config = configuration();

    expect(config.nodeEnv).toBe('development');
    expect(config.port).toBe(3000);
    expect(config.apiPrefix).toBe('api');
    expect(config.serviceName).toBe('vitalflow-api');
    expect(config.bedsSimulatorUrl).toBe('http://localhost:3001');
  });
});
