import {
  BED_CONNECTOR_POLICY,
  parseAssignBedResponse,
  parseBedsStatusResponse,
  type AssignBedRequest,
} from '@vitalflow/shared';
import type {
  BedAssignmentAttempt,
  BedAssignmentGateway,
  RemoteBedAssignment,
} from '../../application/ports/bed-assignment.gateway.port';
import { boxId, patientId, type PatientId } from '../../domain/value-objects/identifiers';

export interface HttpBedAssignmentGatewayOptions {
  /** Base URL del simulador (sin barra final), p. ej. `http://127.0.0.1:3001`. */
  readonly baseUrl: string;
  /** Cliente HTTP inyectable (pruebas). Por defecto `globalThis.fetch`. */
  readonly fetchImpl?: typeof fetch;
  /** Timeout para `GET /estado` (O3). Por defecto `BED_CONNECTOR_POLICY.attemptTimeoutMs`. */
  readonly listTimeoutMs?: number;
}

/**
 * Adaptador HTTP del puerto `BedAssignmentGateway` (VF-010).
 * Un intento por llamada: timeout, 503 → `UNAVAILABLE`, 200 validado → `ASSIGNED`.
 * La política de reintentos vive en `AssignBedUseCase`.
 */
export class HttpBedAssignmentGateway implements BedAssignmentGateway {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly listTimeoutMs: number;

  constructor(options: HttpBedAssignmentGatewayOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.listTimeoutMs = options.listTimeoutMs ?? BED_CONNECTOR_POLICY.attemptTimeoutMs;
  }

  async requestAssignment(
    patient: PatientId,
    idempotencyKey: string,
    timeoutMs: number,
  ): Promise<BedAssignmentAttempt> {
    const body: AssignBedRequest = {
      paciente_id: patient,
      clave: idempotencyKey,
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await this.fetchImpl(`${this.baseUrl}/asignar`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (response.status === 503) {
        return { kind: 'UNAVAILABLE', httpStatus: 503 };
      }

      if (response.status === 409 || response.status === 400) {
        const detail = await safeText(response);
        return {
          kind: 'TRANSPORT_ERROR',
          message: `HTTP ${String(response.status)}: ${detail}`,
        };
      }

      if (!response.ok) {
        return {
          kind: 'TRANSPORT_ERROR',
          message: `HTTP ${String(response.status)} inesperado en POST /asignar.`,
        };
      }

      const json: unknown = await response.json();
      const parsed = parseAssignBedResponse(json);
      if (!parsed.ok) {
        return {
          kind: 'TRANSPORT_ERROR',
          message: `Respuesta de asignación inválida: ${parsed.issues.map((i) => i.message).join('; ')}`,
        };
      }
      if (parsed.value.paciente_id !== patient) {
        return {
          kind: 'TRANSPORT_ERROR',
          message: 'La respuesta de asignación no corresponde al paciente solicitado.',
        };
      }
      return { kind: 'ASSIGNED', box: boxId(parsed.value.box) };
    } catch (error) {
      if (isAbortError(error)) {
        return { kind: 'TIMEOUT' };
      }
      return {
        kind: 'TRANSPORT_ERROR',
        message: error instanceof Error ? error.message : 'Error de transporte desconocido.',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async listAssignments(): Promise<readonly RemoteBedAssignment[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.listTimeoutMs);

    try {
      const response = await this.fetchImpl(`${this.baseUrl}/estado`, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`GET /estado falló con HTTP ${String(response.status)}.`);
      }
      const json: unknown = await response.json();
      const parsed = parseBedsStatusResponse(json);
      if (!parsed.ok) {
        throw new Error(
          `Estado de camas inválido: ${parsed.issues.map((i) => i.message).join('; ')}`,
        );
      }
      return parsed.value.map((row) => ({
        patientId: patientId(row.paciente_id),
        box: boxId(row.box),
      }));
    } catch (error) {
      if (isAbortError(error)) {
        throw new Error(
          `GET /estado excedió el tiempo máximo de ${String(this.listTimeoutMs)} ms.`,
        );
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof Error && error.name === 'AbortError') ||
    (typeof DOMException !== 'undefined' &&
      error instanceof DOMException &&
      error.name === 'AbortError')
  );
}

async function safeText(response: Response): Promise<string> {
  try {
    return (await response.text()).slice(0, 200);
  } catch {
    return '(sin cuerpo)';
  }
}
