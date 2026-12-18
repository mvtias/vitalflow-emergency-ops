import { canonicalizeEmergencyEvent } from '@vitalflow/shared';
import { InvalidCategoryError, InvalidIdentifierError, InvalidTimestampError } from '../errors';
import { syntheticRecord } from '../testing/synthetic-events.fixture';
import { toEmergencyEvent } from './emergency-event';
import { classifyRepeatedEvent } from './idempotency';

describe('Traducción de contrato a evento de dominio', () => {
  it('debe traducir un triage con su categoría como value object', () => {
    const event = toEmergencyEvent(syntheticRecord.triage('PAC-T01', '08:10', 4));
    expect(event.type).toBe('triage');
    expect(event.patientId).toBe('PAC-T01');
    expect(event.occurredAt.toString()).toBe('2030-01-15T08:10');
    expect(event.type === 'triage' && event.category.label).toBe('C4');
  });

  it('debe traducir un inicio de atención con su box', () => {
    const event = toEmergencyEvent(syntheticRecord.inicioAtencion('PAC-T01', '08:30', 'BOX-4'));
    expect(event.type === 'inicio_atencion' && event.box).toBe('BOX-4');
  });

  it.each(['llegada', 'alta', 'hospitalizacion'] as const)(
    'debe traducir un evento "%s" sin campos adicionales',
    (tipo) => {
      const record = syntheticRecord[tipo]('PAC-T01', '09:00');
      expect(Object.keys(toEmergencyEvent(record)).sort()).toEqual([
        'eventId',
        'occurredAt',
        'patientId',
        'type',
      ]);
    },
  );

  it('debe proteger invariantes aunque se omita el parsing del borde', () => {
    const base = syntheticRecord.llegada('PAC-T01', '08:00');
    expect(() => toEmergencyEvent({ ...base, fecha_hora: '2030-02-30T08:00' })).toThrow(
      InvalidTimestampError,
    );
    expect(() => toEmergencyEvent({ ...base, paciente_id: '' })).toThrow(InvalidIdentifierError);
    const triage = syntheticRecord.triage('PAC-T01', '08:00', 3);
    expect(() => toEmergencyEvent({ ...triage, categoria: 9 } as never)).toThrow(
      InvalidCategoryError,
    );
  });
});

describe('Clasificación de eventos repetidos (idempotencia)', () => {
  const record = syntheticRecord.triage('PAC-T02', '10:00', 3);

  it('debe tratar un reenvío idéntico como duplicado (CA3, nivel modelo)', () => {
    const fingerprint = canonicalizeEmergencyEvent(record);
    expect(classifyRepeatedEvent(fingerprint, canonicalizeEmergencyEvent({ ...record }))).toBe(
      'DUPLICATE',
    );
  });

  it('debe tratar un event_id reutilizado con otro contenido como conflicto', () => {
    const stored = canonicalizeEmergencyEvent(record);
    const changed = canonicalizeEmergencyEvent({ ...record, categoria: 2 } as typeof record);
    expect(classifyRepeatedEvent(stored, changed)).toBe('CONFLICT');
  });
});
