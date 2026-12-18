import { parseFechaHoraParts } from '@vitalflow/shared';
import { InvalidDurationError, InvalidTimestampError } from '../errors';

const MS_PER_MINUTE = 60_000;

/**
 * Instante del reloj del servicio de urgencia, con precisión de minuto (ADR-005).
 *
 * Los datos oficiales usan hora local sin zona horaria (`YYYY-MM-DDTHH:mm`). Se representa como
 * minutos transcurridos en una línea de tiempo "naive" (aritmética UTC sin desplazamientos), de
 * modo que las esperas no dependen de la zona horaria del proceso ni de cambios de horario.
 */
export class ClinicalTime {
  private constructor(private readonly epochMinutes: number) {}

  static parse(value: string): ClinicalTime {
    const parts = parseFechaHoraParts(value);
    if (parts === null) {
      throw new InvalidTimestampError(value);
    }
    const ms = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    return new ClinicalTime(ms / MS_PER_MINUTE);
  }

  /** Minutos transcurridos desde `earlier` hasta este instante. Exige `earlier <= this`. */
  minutesSince(earlier: ClinicalTime): number {
    const minutes = this.epochMinutes - earlier.epochMinutes;
    if (minutes < 0) {
      throw new InvalidDurationError(
        `El instante ${earlier.toString()} es posterior a ${this.toString()}; la espera no puede ser negativa.`,
      );
    }
    return minutes;
  }

  plusMinutes(minutes: number): ClinicalTime {
    if (!Number.isSafeInteger(minutes)) {
      throw new InvalidDurationError(`La cantidad de minutos debe ser entera: ${minutes}.`);
    }
    return new ClinicalTime(this.epochMinutes + minutes);
  }

  isBefore(other: ClinicalTime): boolean {
    return this.epochMinutes < other.epochMinutes;
  }

  isAfter(other: ClinicalTime): boolean {
    return this.epochMinutes > other.epochMinutes;
  }

  equals(other: ClinicalTime): boolean {
    return this.epochMinutes === other.epochMinutes;
  }

  /** Comparador para ordenamientos deterministas. */
  static compare(a: ClinicalTime, b: ClinicalTime): number {
    return a.epochMinutes - b.epochMinutes;
  }

  /** Formato oficial `YYYY-MM-DDTHH:mm`. */
  toString(): string {
    return new Date(this.epochMinutes * MS_PER_MINUTE).toISOString().slice(0, 16);
  }

  toJSON(): string {
    return this.toString();
  }
}
