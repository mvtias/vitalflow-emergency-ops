export type LogLevel = 'info' | 'warn' | 'error';

export interface SimulatorLogger {
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}

export function createConsoleLogger(
  stdout: Pick<NodeJS.WriteStream, 'write'> = process.stdout,
  stderr: Pick<NodeJS.WriteStream, 'write'> = process.stderr,
): SimulatorLogger {
  const emit = (level: LogLevel, message: string, context?: Record<string, unknown>): void => {
    const entry = {
      timestamp: new Date().toISOString(),
      service: 'beds-simulator',
      level,
      message,
      ...(context ?? {}),
    };
    const line = `${JSON.stringify(entry)}\n`;
    if (level === 'error') {
      stderr.write(line);
      return;
    }
    stdout.write(line);
  };

  return {
    info: (message, context) => emit('info', message, context),
    warn: (message, context) => emit('warn', message, context),
    error: (message, context) => emit('error', message, context),
  };
}

export function createSilentLogger(): SimulatorLogger {
  const noop = (): void => {};
  return { info: noop, warn: noop, error: noop };
}
