import type { Clock } from '../../application/ports/clock.port';
import { ClinicalTime } from '../../domain/value-objects/clinical-time';

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** Hora local del servidor con precisión de minuto (`YYYY-MM-DDTHH:mm`), sin zona horaria. */
export function formatLocalMinute(date: Date): string {
  return (
    `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

/** Reloj real del servicio (adaptador de salida del puerto `Clock`). */
export class SystemClock implements Clock {
  now(): ClinicalTime {
    return ClinicalTime.parse(formatLocalMinute(new Date()));
  }
}
