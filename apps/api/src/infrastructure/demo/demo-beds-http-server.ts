import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  parseAssignBedRequest,
  type AssignBedResponse,
  type BedsStatusResponse,
} from '@vitalflow/shared';

export interface ScriptedBedsServerOptions {
  /** Cantidad de respuestas HTTP 503 iniciales antes de devolver 200 OK (por paciente). */
  readonly failuresBeforeSuccess: number;
  /** Si es verdadero, responde siempre HTTP 503 (caída persistente). */
  readonly alwaysUnavailable?: boolean;
  /** Prefijo del box asignado (por defecto `BOX-DEMO`). */
  readonly boxPrefix?: string;
}

export interface RunningDemoBedsServer {
  readonly baseUrl: string;
  close(): Promise<void>;
}

/**
 * Servidor HTTP loopback determinista para la demo CLI (`npm run demo`).
 * Cumple el contrato oficial `POST /asignar` y `GET /estado` (`@vitalflow/shared`) con
 * idempotencia por `clave` y sin doble asignación, permitiendo demostrar con HTTP real
 * éxito inmediato, recuperación tras 2×503 y degradación controlada por caída persistente.
 */
export async function startScriptedDemoBedsServer(
  options: ScriptedBedsServerOptions,
): Promise<RunningDemoBedsServer> {
  const byKey = new Map<string, AssignBedResponse>();
  const byPatient = new Map<
    string,
    { readonly key: string; readonly response: AssignBedResponse }
  >();
  const attemptsByPatient = new Map<string, number>();
  const boxPrefix = options.boxPrefix ?? 'BOX-DEMO';
  let nextBoxNumber = 1;

  const server: Server = createServer((req, res) => {
    void handleRequest(req, res);
  });

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method === 'GET' && req.url === '/estado') {
      const payload: BedsStatusResponse = [...byKey.values()];
      sendJson(res, 200, payload);
      return;
    }

    if (req.method === 'POST' && req.url === '/asignar') {
      const rawBody = await readBody(req);
      let json: unknown;
      try {
        json = JSON.parse(rawBody);
      } catch {
        sendJson(res, 400, { error: 'JSON inválido' });
        return;
      }

      const parsed = parseAssignBedRequest(json);
      if (!parsed.ok) {
        sendJson(res, 400, { error: 'Solicitud inválida', issues: parsed.issues });
        return;
      }

      const { paciente_id: patient, clave: key } = parsed.value;
      const existingByKey = byKey.get(key);
      if (existingByKey !== undefined) {
        if (existingByKey.paciente_id !== patient) {
          sendJson(res, 409, { error: 'Clave reutilizada para otro paciente' });
          return;
        }
        sendJson(res, 200, existingByKey);
        return;
      }

      const attempt = (attemptsByPatient.get(patient) ?? 0) + 1;
      attemptsByPatient.set(patient, attempt);

      if (options.alwaysUnavailable === true || attempt <= options.failuresBeforeSuccess) {
        sendJson(res, 503, { error: 'Sistema de camas temporalmente no disponible' });
        return;
      }

      const existingByPatient = byPatient.get(patient);
      if (existingByPatient !== undefined && existingByPatient.key !== key) {
        sendJson(res, 409, { error: 'El paciente ya posee un box asignado con otra clave' });
        return;
      }

      const assigned: AssignBedResponse = {
        paciente_id: patient,
        box: `${boxPrefix}-${String(nextBoxNumber++)}`,
      };
      byKey.set(key, assigned);
      byPatient.set(patient, { key, response: assigned });
      sendJson(res, 200, assigned);
      return;
    }

    sendJson(res, 404, { error: 'Ruta no encontrada' });
  }

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${String(address.port)}`;

  return {
    baseUrl,
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.close((error) => {
          if (error !== undefined) {
            rejectClose(error);
            return;
          }
          resolveClose();
        });
      }),
  };
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', rejectBody);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}
