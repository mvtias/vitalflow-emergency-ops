import { createConsoleLogger } from './logger';
import { createBedsSimulatorServer } from './http-server';

const logger = createConsoleLogger();

async function bootstrap(): Promise<void> {
  const handle = createBedsSimulatorServer({ logger });
  await handle.start();

  const shutdown = (signal: string): void => {
    logger.info('Deteniendo simulador de camas', { senal: signal });
    void handle
      .close()
      .then(() => process.exit(0))
      .catch((error: unknown) => {
        logger.error('Error al cerrar el simulador de camas', {
          detalle: error instanceof Error ? error.message : String(error),
        });
        process.exit(1);
      });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

void bootstrap().catch((error: unknown) => {
  logger.error('No se pudo iniciar el simulador de camas', {
    detalle: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
});
