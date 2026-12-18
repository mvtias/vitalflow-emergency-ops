import type { Clock } from '../../application/ports/clock.port';
import { InvalidDurationError } from '../../domain/errors';
import type { ClinicalTime } from '../../domain/value-objects/clinical-time';

/**
 * Reloj controlado para pruebas y para el replay determinista (VF-013).
 * Solo avanza: retroceder el tiempo de evaluación rompería la monotonía de las decisiones.
 */
export class ManualClock implements Clock {
  constructor(private current: ClinicalTime) {}

  now(): ClinicalTime {
    return this.current;
  }

  advanceTo(instant: ClinicalTime): void {
    if (instant.isBefore(this.current)) {
      throw new InvalidDurationError(
        `El reloj no puede retroceder de ${this.current.toString()} a ${instant.toString()}.`,
      );
    }
    this.current = instant;
  }

  advanceMinutes(minutes: number): void {
    if (minutes < 0) {
      throw new InvalidDurationError(`El reloj no puede retroceder (${minutes} min).`);
    }
    this.current = this.current.plusMinutes(minutes);
  }
}
