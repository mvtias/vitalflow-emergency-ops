import {
  InvalidCategoryError,
  InvalidDurationError,
  InvalidIdentifierError,
  InvalidTimestampError,
} from '../errors';
import { ClinicalTime } from './clinical-time';
import { boxId, eventId, patientId } from './identifiers';
import { TriageCategory } from './triage-category';

describe('ClinicalTime', () => {
  it('debe conservar el formato oficial al serializar', () => {
    const t = ClinicalTime.parse('2030-01-15T08:05');
    expect(t.toString()).toBe('2030-01-15T08:05');
    expect(JSON.stringify({ t })).toBe('{"t":"2030-01-15T08:05"}');
  });

  it('debe calcular minutos transcurridos, incluso cruzando la medianoche', () => {
    const a = ClinicalTime.parse('2030-01-15T23:50');
    const b = ClinicalTime.parse('2030-01-16T00:20');
    expect(b.minutesSince(a)).toBe(30);
    expect(a.minutesSince(a)).toBe(0);
  });

  it('no debe depender de la zona horaria del proceso (sin desplazamientos de horario)', () => {
    // Un día completo siempre mide 1440 minutos en la línea de tiempo naive.
    const start = ClinicalTime.parse('2030-03-10T00:00');
    expect(ClinicalTime.parse('2030-03-11T00:00').minutesSince(start)).toBe(1440);
  });

  it('debe rechazar una espera negativa', () => {
    const a = ClinicalTime.parse('2030-01-15T08:00');
    const b = ClinicalTime.parse('2030-01-15T07:59');
    expect(() => b.minutesSince(a)).toThrow(InvalidDurationError);
  });

  it.each(['2030-01-15', '2030-01-15T25:00', '', '2030-01-15T08:00:00'])(
    'debe rechazar la fecha inválida %p',
    (value) => {
      expect(() => ClinicalTime.parse(value)).toThrow(InvalidTimestampError);
    },
  );

  it('debe comparar y desplazar instantes', () => {
    const a = ClinicalTime.parse('2030-01-15T08:00');
    const b = a.plusMinutes(15);
    expect(b.toString()).toBe('2030-01-15T08:15');
    expect(a.isBefore(b)).toBe(true);
    expect(b.isAfter(a)).toBe(true);
    expect(a.equals(ClinicalTime.parse('2030-01-15T08:00'))).toBe(true);
    expect([b, a].sort(ClinicalTime.compare)).toEqual([a, b]);
    expect(() => a.plusMinutes(1.5)).toThrow(InvalidDurationError);
  });
});

describe('TriageCategory', () => {
  it('debe crear las cinco categorías con su etiqueta oficial', () => {
    expect([1, 2, 3, 4, 5].map((v) => TriageCategory.of(v).label)).toEqual([
      'C1',
      'C2',
      'C3',
      'C4',
      'C5',
    ]);
    expect(String(TriageCategory.of(3))).toBe('C3');
  });

  it.each([0, 6, -1, 2.5, Number.NaN])('debe rechazar la categoría %p', (value) => {
    expect(() => TriageCategory.of(value)).toThrow(InvalidCategoryError);
  });

  it('debe reutilizar instancias e igualar por valor', () => {
    expect(TriageCategory.of(2)).toBe(TriageCategory.of(2));
    expect(TriageCategory.of(2).equals(TriageCategory.of(2))).toBe(true);
    expect(TriageCategory.of(2).equals(TriageCategory.of(3))).toBe(false);
  });

  it('debe considerar más urgente al número menor', () => {
    expect(TriageCategory.of(2).isMoreUrgentThan(TriageCategory.of(3))).toBe(true);
    expect(TriageCategory.of(3).isMoreUrgentThan(TriageCategory.of(3))).toBe(false);
    expect(TriageCategory.of(5).isMoreUrgentThan(TriageCategory.of(1))).toBe(false);
  });

  it('debe subir exactamente un paso y no superar C1', () => {
    expect(TriageCategory.of(4).oneStepMoreUrgent().label).toBe('C3');
    expect(TriageCategory.of(2).oneStepMoreUrgent().label).toBe('C1');
    expect(() => TriageCategory.of(1).oneStepMoreUrgent()).toThrow(InvalidCategoryError);
  });
});

describe('Identificadores tipados', () => {
  it('debe conservar el valor oficial sin transformarlo', () => {
    expect(eventId('EV-T001')).toBe('EV-T001');
    expect(patientId('PAC-T01')).toBe('PAC-T01');
    expect(boxId('BOX-9')).toBe('BOX-9');
  });

  it.each(['', ' ', 'PAC T01', 'X'.repeat(65)])('debe rechazar el identificador %p', (value) => {
    expect(() => patientId(value)).toThrow(InvalidIdentifierError);
    expect(() => eventId(value)).toThrow(InvalidIdentifierError);
    expect(() => boxId(value)).toThrow(InvalidIdentifierError);
  });

  it('debe exponer un código de error estable y un mensaje en español', () => {
    try {
      patientId('');
      fail('debió lanzar');
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidIdentifierError);
      expect((error as InvalidIdentifierError).code).toBe('INVALID_IDENTIFIER');
      expect((error as InvalidIdentifierError).name).toBe('InvalidIdentifierError');
      expect((error as Error).message).toContain('Identificador de paciente inválido');
    }
  });
});
