import type { TargetTimesConfig } from '@vitalflow/shared';
import { InvalidDurationError } from '../errors';
import { TriageCategory } from '../value-objects/triage-category';

/**
 * Tiempos objetivo por categoría (R2), construidos exclusivamente desde `tiempos_objetivo.json`
 * ya validado. No existen valores por defecto en código: la fuente oficial es la única verdad.
 *
 * Semántica de borde: una espera **igual** al objetivo no lo excede; lo excede la espera
 * estrictamente mayor ("se le pasó el tiempo").
 */
export class TargetTimePolicy {
  private constructor(private readonly minutesByCategory: TargetTimesConfig['objetivo']) {}

  static fromConfig(config: TargetTimesConfig): TargetTimePolicy {
    return new TargetTimePolicy({ ...config.objetivo });
  }

  targetMinutesFor(category: TriageCategory): number {
    return this.minutesByCategory[category.label];
  }

  isTargetExceeded(category: TriageCategory, waitingMinutes: number): boolean {
    assertWaitingMinutes(waitingMinutes);
    return waitingMinutes > this.targetMinutesFor(category);
  }
}

function assertWaitingMinutes(minutes: number): void {
  if (!Number.isSafeInteger(minutes) || minutes < 0) {
    throw new InvalidDurationError(`La espera debe ser un entero de minutos >= 0: ${minutes}.`);
  }
}
