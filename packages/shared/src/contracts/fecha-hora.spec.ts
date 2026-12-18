import { isValidFechaHora, parseFechaHoraParts } from './fecha-hora';

describe('Formato fecha_hora oficial', () => {
  it('debe descomponer una fecha válida', () => {
    expect(parseFechaHoraParts('2030-01-15T08:05')).toEqual({
      year: 2030,
      month: 1,
      day: 15,
      hour: 8,
      minute: 5,
    });
  });

  it('debe aceptar el 29 de febrero solo en años bisiestos', () => {
    expect(isValidFechaHora('2028-02-29T00:00')).toBe(true);
    expect(isValidFechaHora('2030-02-29T00:00')).toBe(false);
  });

  it('debe aceptar los extremos del día', () => {
    expect(isValidFechaHora('2030-01-15T00:00')).toBe(true);
    expect(isValidFechaHora('2030-01-15T23:59')).toBe(true);
  });

  it('debe rechazar el día 0 y valores no textuales', () => {
    expect(isValidFechaHora('2030-01-00T08:00')).toBe(false);
    expect(isValidFechaHora(undefined)).toBe(false);
    expect(parseFechaHoraParts('no-es-fecha')).toBeNull();
  });
});
