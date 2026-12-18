import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { parseAssignBedRequest, type HealthStatus, type ParseIssue } from '@vitalflow/shared';
import { loadSimulatorConfig, type BedsSimulatorConfig } from './config';
import { createConsoleLogger, type SimulatorLogger } from './logger';
import { BedsSimulatorEngine, type DelayFn } from './simulator-engine';
import type { RandomSource } from './random';

const MAX_BODY_BYTES = 16 * 1024;

export interface CreateBedsSimulatorServerOptions {
  readonly config?: Partial<BedsSimulatorConfig>;
  readonly engine?: BedsSimulatorEngine;
  readonly logger?: SimulatorLogger;
  readonly random?: RandomSource;
  readonly delay?: DelayFn;
}

export interface BedsSimulatorServerHandle {
  readonly server: Server;
  readonly engine: BedsSimulatorEngine;
  readonly config: BedsSimulatorConfig;
  start(): Promise<{ readonly port: number; readonly url: string }>;
  close(): Promise<void>;
}

class PayloadTooLargeError extends Error {
  constructor() {
    super('El cuerpo de la solicitud excede el tamaño máximo permitido.');
    this.name = 'PayloadTooLargeError';
  }
}

class InvalidJsonError extends Error {
  constructor() {
    super('El cuerpo de la solicitud no contiene JSON válido.');
    this.name = 'InvalidJsonError';
  }
}

export function createBedsSimulatorServer(
  options: CreateBedsSimulatorServerOptions = {},
): BedsSimulatorServerHandle {
  const baseConfig = loadSimulatorConfig();
  const config: BedsSimulatorConfig = { ...baseConfig, ...options.config };
  const logger = options.logger ?? createConsoleLogger();
  const engine =
    options.engine ??
    new BedsSimulatorEngine({
      seed: config.seed,
      random: options.random,
      fastMode: config.fastMode,
      minLatencyMs: config.minLatencyMs,
      maxLatencyMs: config.maxLatencyMs,
      failureRate: config.failureRate,
      fastModeDivisor: config.fastModeDivisor,
      delay: options.delay,
    });

  const server = createServer((req, res) => {
    void handleRequest(req, res, engine, logger);
  });

  return {
    server,
    engine,
    config,
    start(): Promise<{ readonly port: number; readonly url: string }> {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.port, config.host, () => {
          server.off('error', reject);
          const address = server.address() as AddressInfo;
          const clientHost =
            config.host === '0.0.0.0' || config.host === '::' ? '127.0.0.1' : config.host;
          const url = `http://${clientHost}:${address.port}`;
          logger.info('Simulador de camas escuchando', {
            host: config.host,
            puerto: address.port,
            semilla: config.seed,
            modoRapido: config.fastMode,
          });
          resolve({ port: address.port, url });
        });
      });
    },
    close(): Promise<void> {
      return new Promise((resolve, reject) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    },
  };
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  engine: BedsSimulatorEngine,
  logger: SimulatorLogger,
): Promise<void> {
  const pathname = extractPathname(req.url);
  const method = req.method ?? 'GET';

  if (pathname === '/health') {
    if (method !== 'GET') {
      sendMethodNotAllowed(res, 'GET');
      return;
    }
    const body: HealthStatus = {
      status: 'ok',
      service: 'beds-simulator',
      timestamp: new Date().toISOString(),
    };
    sendJson(res, 200, body);
    return;
  }

  if (pathname === '/estado') {
    if (method !== 'GET') {
      sendMethodNotAllowed(res, 'GET');
      return;
    }
    const status = engine.getStatus();
    logger.info('Consulta de estado de asignaciones', { totalAsignaciones: status.length });
    sendJson(res, 200, status);
    return;
  }

  if (pathname === '/asignar') {
    if (method !== 'POST') {
      sendMethodNotAllowed(res, 'POST');
      return;
    }
    await handleAssign(req, res, engine, logger);
    return;
  }

  sendJson(res, 404, {
    statusCode: 404,
    error: 'NOT_FOUND',
    message: 'Ruta no encontrada en el simulador de camas.',
  });
}

async function handleAssign(
  req: IncomingMessage,
  res: ServerResponse,
  engine: BedsSimulatorEngine,
  logger: SimulatorLogger,
): Promise<void> {
  let rawBody: unknown;
  try {
    rawBody = await readJsonBody(req);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      logger.warn('Solicitud rechazada por exceder tamaño máximo', { ruta: '/asignar' });
      sendJson(res, 413, {
        statusCode: 413,
        error: 'PAYLOAD_TOO_LARGE',
        message: error.message,
      });
      return;
    }
    if (error instanceof InvalidJsonError) {
      logger.warn('Solicitud rechazada por JSON inválido', { ruta: '/asignar' });
      sendJson(res, 400, {
        statusCode: 400,
        error: 'INVALID_JSON',
        message: error.message,
      });
      return;
    }
    logger.error('Error inesperado al leer el cuerpo de la solicitud', {
      detalle: error instanceof Error ? error.message : String(error),
    });
    sendJson(res, 500, {
      statusCode: 500,
      error: 'INTERNAL_ERROR',
      message: 'Error interno al leer la solicitud.',
    });
    return;
  }

  const parsed = parseAssignBedRequest(rawBody);
  if (!parsed.ok) {
    logger.warn('Solicitud de asignación inválida según contrato', {
      problemas: parsed.issues.map((issue) => `${issue.code}:${issue.field ?? '-'}`),
    });
    sendValidationError(res, parsed.issues);
    return;
  }

  const outcome = await engine.assign(parsed.value);

  const clientDisconnected = res.destroyed || res.writableEnded || (req.socket?.destroyed ?? false);
  if (clientDisconnected) {
    if (outcome.kind === 'ASSIGNED' || outcome.kind === 'REUSED') {
      logger.warn('Respuesta perdida: el cliente cerró la conexión tras confirmar la asignación', {
        pacienteId: outcome.response.paciente_id,
        box: outcome.response.box,
        clave: parsed.value.clave,
        latenciaMs: outcome.latencyMs,
      });
    } else {
      logger.warn('El cliente cerró la conexión antes de recibir la respuesta', {
        pacienteId: parsed.value.paciente_id,
        clave: parsed.value.clave,
        resultado: outcome.kind,
        latenciaMs: outcome.latencyMs,
      });
    }
    return;
  }

  switch (outcome.kind) {
    case 'ASSIGNED':
      logger.info('Box asignado al paciente', {
        pacienteId: outcome.response.paciente_id,
        box: outcome.response.box,
        clave: parsed.value.clave,
        latenciaMs: outcome.latencyMs,
      });
      sendJson(res, 200, outcome.response);
      return;

    case 'REUSED':
      logger.info('Solicitud idempotente reutilizada sin nueva asignación', {
        pacienteId: outcome.response.paciente_id,
        box: outcome.response.box,
        clave: parsed.value.clave,
        latenciaMs: outcome.latencyMs,
      });
      sendJson(res, 200, outcome.response);
      return;

    case 'UNAVAILABLE':
      logger.warn('Falla simulada 503 en asignación de box', {
        pacienteId: parsed.value.paciente_id,
        clave: parsed.value.clave,
        latenciaMs: outcome.latencyMs,
      });
      sendJson(res, outcome.httpStatus, {
        statusCode: outcome.httpStatus,
        error: 'SERVICE_UNAVAILABLE',
        message: 'Sistema de camas temporalmente no disponible. Reintente con la misma clave.',
      });
      return;

    case 'KEY_CONFLICT':
      logger.warn('Conflicto de clave de idempotencia usada por otro paciente', {
        pacienteSolicitado: parsed.value.paciente_id,
        pacienteExistente: outcome.existingPatientId,
        clave: parsed.value.clave,
      });
      sendJson(res, 409, {
        statusCode: 409,
        error: 'IDEMPOTENCY_KEY_CONFLICT',
        message: `La clave "${parsed.value.clave}" ya está asociada a otro paciente.`,
      });
      return;

    case 'PATIENT_CONFLICT':
      logger.warn('Conflicto: el paciente ya tiene un box asignado con otra clave', {
        pacienteId: parsed.value.paciente_id,
        boxExistente: outcome.existingBox,
        claveRecibida: parsed.value.clave,
      });
      sendJson(res, 409, {
        statusCode: 409,
        error: 'PATIENT_ALREADY_ASSIGNED',
        message: `El paciente "${parsed.value.paciente_id}" ya tiene un box asignado con otra clave; no se permite doble asignación.`,
      });
      return;
  }
}

function extractPathname(rawUrl: string | undefined): string {
  if (rawUrl === undefined || rawUrl === '') {
    return '/';
  }
  const queryIndex = rawUrl.indexOf('?');
  return queryIndex === -1 ? rawUrl : rawUrl.slice(0, queryIndex);
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (error: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      reject(error);
    };

    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        fail(new PayloadTooLargeError());
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) {
        return;
      }
      settled = true;
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (text.length === 0) {
        reject(new InvalidJsonError());
        return;
      }
      try {
        resolve(JSON.parse(text) as unknown);
      } catch {
        reject(new InvalidJsonError());
      }
    });

    req.on('error', (error) => {
      fail(error);
    });
  });
}

function sendValidationError(res: ServerResponse, issues: readonly ParseIssue[]): void {
  sendJson(res, 400, {
    statusCode: 400,
    error: 'VALIDATION_ERROR',
    message: 'La solicitud de asignación no cumple el contrato oficial.',
    issues,
  });
}

function sendMethodNotAllowed(res: ServerResponse, allow: string): void {
  const payload = JSON.stringify({
    statusCode: 405,
    error: 'METHOD_NOT_ALLOWED',
    message: `Método HTTP no permitido. Métodos aceptados: ${allow}.`,
  });
  res.writeHead(405, {
    Allow: allow,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  if (res.destroyed || res.writableEnded) {
    return;
  }
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}
