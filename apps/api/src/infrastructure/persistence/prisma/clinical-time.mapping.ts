import { ClinicalTime } from '../../../domain/value-objects/clinical-time';

/**
 * Error de infraestructura: un registro persistido no se puede reconstruir (datos corruptos o
 * escritos fuera de los adaptadores). Se informa; no se corrige ni se trata como rechazo de negocio.
 */
export class PersistedRecordError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/**
 * `ClinicalTime` ↔ `TIMESTAMP(0) WITHOUT TIME ZONE`.
 *
 * Prisma interpreta un `Date` como UTC al escribir y leer columnas sin zona horaria. Como
 * `ClinicalTime` usa una línea de tiempo "naive" con aritmética UTC (ADR-005), la hora de pared se
 * guarda tal cual, sin desplazamientos, con independencia de la zona horaria del proceso.
 */
export function clinicalTimeToDate(time: ClinicalTime): Date {
  return new Date(`${time.toString()}:00.000Z`);
}

export function dateToClinicalTime(date: Date): ClinicalTime {
  if (date.getUTCSeconds() !== 0 || date.getUTCMilliseconds() !== 0) {
    throw new PersistedRecordError(
      `Instante persistido con precisión menor a un minuto: ${date.toISOString()}.`,
    );
  }
  return ClinicalTime.parse(date.toISOString().slice(0, 16));
}

export function optionalDate(time: ClinicalTime | null): Date | null {
  return time === null ? null : clinicalTimeToDate(time);
}

export function optionalClinicalTime(date: Date | null): ClinicalTime | null {
  return date === null ? null : dateToClinicalTime(date);
}
