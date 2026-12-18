/**
 * Formato temporal oficial de `eventos.jsonl` y `ejemplos_aceptacion.json`:
 * `YYYY-MM-DDTHH:mm`, precisión de minuto y sin zona horaria (hora local del servicio ficticio).
 */
export const FECHA_HORA_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

export interface FechaHoraParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
}

/**
 * Descompone un `fecha_hora` oficial validando además que la fecha exista en el calendario
 * (rechaza `2026-02-30T10:00` o `2026-12-16T24:00`). Devuelve `null` si no es válido.
 */
export function parseFechaHoraParts(value: string): FechaHoraParts | null {
  const match = FECHA_HORA_PATTERN.exec(value);
  if (match === null) {
    return null;
  }
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || day < 1) {
    return null;
  }
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > daysInMonth) {
    return null;
  }
  return { year, month, day, hour, minute };
}

export function isValidFechaHora(value: unknown): value is string {
  return typeof value === 'string' && parseFechaHoraParts(value) !== null;
}
