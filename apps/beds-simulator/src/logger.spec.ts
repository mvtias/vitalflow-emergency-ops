import { createConsoleLogger, createSilentLogger } from './logger';

describe('Logger funcional del simulador (logger)', () => {
  it('emite líneas JSON estructuradas en español a stdout y stderr', () => {
    const out: string[] = [];
    const err: string[] = [];
    const logger = createConsoleLogger(
      { write: (chunk: string | Uint8Array) => Boolean(out.push(String(chunk))) },
      { write: (chunk: string | Uint8Array) => Boolean(err.push(String(chunk))) },
    );

    logger.info('Box asignado al paciente', { pacienteId: 'PAC-T1', box: 'BOX-1' });
    logger.warn('Falla simulada 503 en asignación de box', { pacienteId: 'PAC-T2' });
    logger.error('Error inesperado', { detalle: 'fallo' });

    expect(out).toHaveLength(2);
    expect(err).toHaveLength(1);
    expect(JSON.parse(out[0]!)).toMatchObject({
      service: 'beds-simulator',
      level: 'info',
      message: 'Box asignado al paciente',
      pacienteId: 'PAC-T1',
      box: 'BOX-1',
    });
    expect(JSON.parse(out[1]!)).toMatchObject({ level: 'warn' });
    expect(JSON.parse(err[0]!)).toMatchObject({ level: 'error', detalle: 'fallo' });
  });

  it('ofrece un logger silencioso para pruebas', () => {
    const silent = createSilentLogger();
    expect(() => {
      silent.info('info');
      silent.warn('warn');
      silent.error('error');
    }).not.toThrow();
  });
});
