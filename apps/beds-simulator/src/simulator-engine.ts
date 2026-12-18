import {
  BEDS_CONTRACT,
  type AssignBedRequest,
  type AssignBedResponse,
  type BedsStatusResponse,
} from '@vitalflow/shared';
import { createSeededRandom, type RandomSource } from './random';

export type DelayFn = (ms: number) => Promise<void>;

export interface BedsSimulatorEngineOptions {
  readonly seed?: number | string;
  readonly random?: RandomSource;
  readonly fastMode?: boolean;
  readonly minLatencyMs?: number;
  readonly maxLatencyMs?: number;
  readonly failureRate?: number;
  readonly fastModeDivisor?: number;
  readonly delay?: DelayFn;
  readonly boxPrefix?: string;
}

export type AssignAttemptOutcome =
  | {
      readonly kind: 'ASSIGNED';
      readonly response: AssignBedResponse;
      readonly latencyMs: number;
      readonly idempotentReplay: false;
    }
  | {
      readonly kind: 'REUSED';
      readonly response: AssignBedResponse;
      readonly latencyMs: number;
      readonly idempotentReplay: true;
    }
  | {
      readonly kind: 'UNAVAILABLE';
      readonly httpStatus: number;
      readonly latencyMs: number;
    }
  | {
      readonly kind: 'KEY_CONFLICT';
      readonly existingPatientId: string;
      readonly latencyMs: number;
    }
  | {
      readonly kind: 'PATIENT_CONFLICT';
      readonly existingBox: string;
      readonly latencyMs: number;
    };

interface PatientRecord {
  readonly key: string;
  readonly assignment: AssignBedResponse;
}

const defaultDelay: DelayFn = (ms) =>
  ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Motor en memoria del simulador de camas (`sistema_camas_simulado.md`, VF-009).
 *
 * Reglas oficiales implementadas:
 * - Latencia simulada entre `minLatencyMs` (0 ms) y `maxLatencyMs` (6000 ms), dividida por
 *   `fastModeDivisor` (10) en modo rápido.
 * - Falla HTTP 503 con tasa `failureRate` (1/5) usando una fuente pseudoaleatoria reproducible.
 * - Idempotencia por `clave`: repetir `(paciente_id, clave)` devuelve siempre el mismo box.
 * - Un paciente nunca recibe dos boxes; `GET /estado` refleja las asignaciones confirmadas sin
 *   mutar el estado.
 *
 * Decisiones técnicas propias del simulador (documentadas en docs/local/VF-009-report.md):
 * - No se inventa una capacidad máxima de boxes (`BOX-1`, `BOX-2`, ...).
 * - Misma `clave` con otro `paciente_id`: `KEY_CONFLICT` (HTTP 409), sin mutar estado.
 * - Mismo `paciente_id` con otra `clave`: `PATIENT_CONFLICT` (HTTP 409), nunca asigna un segundo box.
 * - Concurrencia: exclusión mutua por recurso (`clave` y `paciente_id`) en orden global estricto,
 *   libre de deadlocks; solicitudes de pacientes distintos corren en paralelo.
 * - Respuesta perdida por timeout del cliente: una vez que una solicitud exitosa completa su
 *   procesamiento, la asignación queda confirmada en memoria; un reintento posterior con la misma
 *   clave recupera exactamente el mismo box.
 */
export class BedsSimulatorEngine {
  private readonly random: RandomSource;
  private readonly fastMode: boolean;
  private readonly minLatencyMs: number;
  private readonly maxLatencyMs: number;
  private readonly failureRate: number;
  private readonly fastModeDivisor: number;
  private readonly delay: DelayFn;
  private readonly boxPrefix: string;

  private readonly assignmentsByKey = new Map<string, AssignBedResponse>();
  private readonly assignmentByPatient = new Map<string, PatientRecord>();
  private readonly assignmentsOrder: AssignBedResponse[] = [];
  private readonly resourceLocks = new Map<string, Promise<void>>();
  private nextBoxNumber = 1;

  constructor(options: BedsSimulatorEngineOptions = {}) {
    this.random = options.random ?? createSeededRandom(options.seed ?? 'vitalflow-beds-default');
    this.fastMode = options.fastMode ?? false;
    this.minLatencyMs = options.minLatencyMs ?? BEDS_CONTRACT.minLatencyMs;
    this.maxLatencyMs = options.maxLatencyMs ?? BEDS_CONTRACT.maxLatencyMs;
    this.failureRate = options.failureRate ?? BEDS_CONTRACT.failureRate;
    this.fastModeDivisor = options.fastModeDivisor ?? BEDS_CONTRACT.fastModeDivisor;
    this.delay = options.delay ?? defaultDelay;
    this.boxPrefix = options.boxPrefix ?? 'BOX';
  }

  /**
   * Procesa un intento de `POST /asignar`.
   * Serializa solicitudes concurrentes que compartan `clave` o `paciente_id` para impedir
   * cualquier doble asignación, incluso cuando un cliente aborta por timeout en vuelo.
   */
  async assign(request: AssignBedRequest): Promise<AssignAttemptOutcome> {
    const resourceKeys = [`k:${request.clave}`, `p:${request.paciente_id}`].sort();
    return this.withLocks(resourceKeys, async () => {
      const latencyMs = this.sampleLatencyMs();
      const shouldFail = this.sampleFailure();

      await this.delay(latencyMs);

      if (shouldFail) {
        return {
          kind: 'UNAVAILABLE',
          httpStatus: BEDS_CONTRACT.failureHttpStatus,
          latencyMs,
        };
      }

      const existingByKey = this.assignmentsByKey.get(request.clave);
      if (existingByKey !== undefined) {
        if (existingByKey.paciente_id !== request.paciente_id) {
          return {
            kind: 'KEY_CONFLICT',
            existingPatientId: existingByKey.paciente_id,
            latencyMs,
          };
        }
        return {
          kind: 'REUSED',
          response: { ...existingByKey },
          latencyMs,
          idempotentReplay: true,
        };
      }

      const existingByPatient = this.assignmentByPatient.get(request.paciente_id);
      if (existingByPatient !== undefined) {
        return {
          kind: 'PATIENT_CONFLICT',
          existingBox: existingByPatient.assignment.box,
          latencyMs,
        };
      }

      const assignment: AssignBedResponse = {
        paciente_id: request.paciente_id,
        box: `${this.boxPrefix}-${this.nextBoxNumber}`,
      };
      this.nextBoxNumber += 1;
      this.assignmentsByKey.set(request.clave, assignment);
      this.assignmentByPatient.set(request.paciente_id, {
        key: request.clave,
        assignment,
      });
      this.assignmentsOrder.push(assignment);

      return {
        kind: 'ASSIGNED',
        response: { ...assignment },
        latencyMs,
        idempotentReplay: false,
      };
    });
  }

  /**
   * Devuelve una copia de solo lectura de todas las asignaciones confirmadas (`GET /estado`).
   * Nunca modifica el estado ni consume muestras del generador pseudoaleatorio.
   */
  getStatus(): BedsStatusResponse {
    return this.assignmentsOrder.map((entry) => ({ ...entry }));
  }

  private sampleLatencyMs(): number {
    const sample = clampUnitSample(this.random.next());
    const span = this.maxLatencyMs - this.minLatencyMs;
    const rawLatencyMs = this.minLatencyMs + Math.round(sample * span);
    if (!this.fastMode) {
      return rawLatencyMs;
    }
    return Math.round(rawLatencyMs / this.fastModeDivisor);
  }

  private sampleFailure(): boolean {
    const sample = clampUnitSample(this.random.next());
    return sample < this.failureRate;
  }

  private async withLocks<T>(keys: readonly string[], fn: () => Promise<T>): Promise<T> {
    const releases: Array<() => void> = [];
    for (const key of keys) {
      const previous = this.resourceLocks.get(key) ?? Promise.resolve();
      let releaseCurrent!: () => void;
      const current = new Promise<void>((resolve) => {
        releaseCurrent = resolve;
      });
      const tail = previous.then(() => current);
      this.resourceLocks.set(key, tail);
      await previous;
      releases.push(() => {
        releaseCurrent();
        if (this.resourceLocks.get(key) === tail) {
          this.resourceLocks.delete(key);
        }
      });
    }

    try {
      return await fn();
    } finally {
      for (let i = releases.length - 1; i >= 0; i -= 1) {
        releases[i]?.();
      }
    }
  }
}

function clampUnitSample(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    return 0;
  }
  if (value >= 1) {
    return 1 - Number.EPSILON;
  }
  return value;
}
