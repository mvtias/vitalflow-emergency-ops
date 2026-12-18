import type { TransactionalPorts, UnitOfWork } from '../ports/unit-of-work.port';

/**
 * Decide si una falla de la unidad de trabajo es **transitoria**: la transacción se revirtió por
 * completo y repetir el mismo trabajo desde cero es seguro (Q32). Lo implementa la infraestructura,
 * que conoce sus códigos de error.
 */
export type TransientFailureClassifier = (error: unknown) => boolean;

/** Información de un reintento, para observabilidad. */
export interface RetryNotice {
  /** Intento que falló (1 = primero). */
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly delayMs: number;
  readonly error: unknown;
}

export interface RetryingUnitOfWorkOptions {
  /** Intentos totales, incluido el primero. Por defecto, 5. */
  readonly maxAttempts?: number;
  /** Espera antes del intento `failedAttempt + 1`. Por defecto, 10 ms × 2^(intento − 1), máx. 200 ms. */
  readonly backoffMs?: (failedAttempt: number) => number;
  /** Espera inyectable (pruebas). */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly onRetry?: (notice: RetryNotice) => void;
}

export const DEFAULT_MAX_ATTEMPTS = 5;
const MAX_BACKOFF_MS = 200;

export function defaultBackoffMs(failedAttempt: number): number {
  return Math.min(10 * 2 ** (failedAttempt - 1), MAX_BACKOFF_MS);
}

/** Se agotaron los intentos ante fallas transitorias. `lastError` es la última falla. */
export class TransientFailureRetriesExhaustedError extends Error {
  constructor(
    readonly attempts: number,
    readonly lastError: unknown,
  ) {
    super(
      `La unidad de trabajo falló ${String(attempts)} veces por fallas transitorias de concurrencia; ` +
        `última causa: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
    );
    this.name = 'TransientFailureRetriesExhaustedError';
  }
}

/**
 * Unidad de trabajo con reintentos acotados (VF-011, Q32).
 *
 * Ante una falla transitoria (conflicto optimista, creación concurrente, interbloqueo), la
 * transacción interna ya se revirtió: se repite **el trabajo completo** en una transacción nueva,
 * que vuelve a leer el estado confirmado y vuelve a decidir con las reglas de dominio. Así una
 * actualización concurrente nunca se pierde ni se sobrescribe.
 *
 * Requisito para el trabajo: no tener efectos fuera de los puertos transaccionales (puede ejecutarse
 * más de una vez). Toda otra falla se propaga sin reintentar; al agotar los intentos se lanza
 * `TransientFailureRetriesExhaustedError` con la última causa: la falla no se oculta (Q17).
 */
export class RetryingUnitOfWork implements UnitOfWork {
  private readonly maxAttempts: number;
  private readonly backoffMs: (failedAttempt: number) => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly onRetry: ((notice: RetryNotice) => void) | undefined;

  constructor(
    private readonly inner: UnitOfWork,
    private readonly isTransient: TransientFailureClassifier,
    options: RetryingUnitOfWorkOptions = {},
  ) {
    const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
      throw new RangeError('maxAttempts debe ser un entero mayor o igual a 1.');
    }
    this.maxAttempts = maxAttempts;
    this.backoffMs = options.backoffMs ?? defaultBackoffMs;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.onRetry = options.onRetry;
  }

  async run<T>(work: (ports: TransactionalPorts) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.inner.run(work);
      } catch (error) {
        if (!this.isTransient(error)) {
          throw error;
        }
        if (attempt >= this.maxAttempts) {
          throw new TransientFailureRetriesExhaustedError(attempt, error);
        }
        const delayMs = this.backoffMs(attempt);
        this.onRetry?.({ attempt, maxAttempts: this.maxAttempts, delayMs, error });
        await this.sleep(delayMs);
      }
    }
  }
}
