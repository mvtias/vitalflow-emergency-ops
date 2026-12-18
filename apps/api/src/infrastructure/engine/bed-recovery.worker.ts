import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EMERGENCY_ENGINE, EmergencyEngine } from '../../application/engine/emergency-engine';
import type { AppConfig } from '../../config/configuration';

/**
 * Worker de recuperación automática de pacientes `PENDING_BOX` ante caídas prolongadas del sistema
 * de camas.
 *
 * - Usa `setTimeout` encadenado (nunca solapa pasadas).
 * - Si el sistema de camas sigue caído o quedan pendientes sin resolver, aplica backoff exponencial
 *   acotado hasta `bedRecoveryMaxBackoffMs` (evita inundar un sistema degradado).
 * - Cuando todos los pendientes se resuelven o hay progreso, reinicia el intervalo base.
 * - Si `BED_RECOVERY_INTERVAL_MS === 0` (valor por defecto en `test`), no agenda timers.
 */
@Injectable()
export class BedRecoveryWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BedRecoveryWorker.name);
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private consecutiveFailures = 0;

  constructor(
    @Inject(EMERGENCY_ENGINE) private readonly engine: EmergencyEngine,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  onModuleInit(): void {
    const baseMs = this.config.get('bedRecoveryIntervalMs', { infer: true });
    if (baseMs <= 0) {
      return;
    }
    this.stopped = false;
    this.logger.log(`Worker de recuperación de camas activo (intervalo base: ${baseMs} ms)`);
    this.scheduleNext(baseMs);
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /** Ejecuta una pasada de recuperación; devuelve el siguiente delay (ms) según el resultado. */
  async runOnce(): Promise<number> {
    const baseMs = this.config.get('bedRecoveryIntervalMs', { infer: true });
    const maxMs = Math.max(baseMs, this.config.get('bedRecoveryMaxBackoffMs', { infer: true }));
    try {
      const pending = await this.engine.listPendingBedAssignments();
      if (pending.length === 0) {
        this.consecutiveFailures = 0;
        return baseMs;
      }

      const summary = await this.engine.reconcilePendingBeds(true);
      const recovered = summary.reconciled.length + summary.retriedAssigned.length;
      if (recovered > 0) {
        this.logger.log(
          `Recuperación de camas: ${summary.reconciled.length} reconciliado(s), ${summary.retriedAssigned.length} asignado(s) por reintento, ${summary.remainingPending.length} pendiente(s).`,
        );
      }

      if (summary.remainingPending.length === 0 || recovered > 0) {
        this.consecutiveFailures = 0;
        return baseMs;
      }

      this.consecutiveFailures += 1;
      return nextBackoffMs(baseMs, maxMs, this.consecutiveFailures);
    } catch (error) {
      this.consecutiveFailures += 1;
      const delayMs = nextBackoffMs(baseMs, maxMs, this.consecutiveFailures);
      this.logger.warn(
        `Pasada de recuperación de camas fallida (intento consecutivo ${this.consecutiveFailures}); próximo intento en ${delayMs} ms: ${error instanceof Error ? error.message : String(error)}`,
      );
      return delayMs;
    }
  }

  private scheduleNext(delayMs: number): void {
    if (this.stopped || delayMs <= 0) {
      return;
    }
    this.timer = setTimeout(() => {
      void this.runOnce().then((nextDelay) => this.scheduleNext(nextDelay));
    }, delayMs);
    this.timer.unref();
  }
}

export function nextBackoffMs(baseMs: number, maxMs: number, consecutiveFailures: number): number {
  const exponent = Math.max(0, Math.min(consecutiveFailures, 10));
  return Math.min(maxMs, baseMs * 2 ** exponent);
}
