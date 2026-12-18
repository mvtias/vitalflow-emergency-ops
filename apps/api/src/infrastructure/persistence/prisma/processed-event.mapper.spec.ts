import type { ProcessedEvent } from '@prisma/client';
import type { ProcessedEventEntry } from '../../../application/ports/processed-event-store.port';
import { ClinicalTime } from '../../../domain/value-objects/clinical-time';
import { eventId, patientId } from '../../../domain/value-objects/identifiers';
import {
  clinicalTimeToDate,
  dateToClinicalTime,
  PersistedRecordError,
} from './clinical-time.mapping';
import { fromProcessedEventRow, toProcessedEventRow } from './processed-event.mapper';

const entry = (overrides: Partial<ProcessedEventEntry> = {}): ProcessedEventEntry => ({
  eventId: eventId('EV-T001'),
  patientId: patientId('PAC-T01'),
  occurredAt: ClinicalTime.parse('2030-01-15T08:05'),
  fingerprint: '{"event_id":"EV-T001"}',
  outcome: 'ACCEPTED',
  rejectionCode: null,
  ...overrides,
});

const row = (overrides: Partial<ProcessedEvent> = {}): ProcessedEvent => ({
  ...toProcessedEventRow(entry()),
  ...overrides,
});

describe('Mapeo de eventos procesados (Prisma)', () => {
  it('debe hacer round-trip de ClinicalTime con precisión de minuto', () => {
    for (const value of ['2030-01-15T00:00', '2030-01-15T23:59', '2030-03-31T02:30']) {
      const time = ClinicalTime.parse(value);
      expect(clinicalTimeToDate(time).toISOString()).toBe(`${value}:00.000Z`);
      expect(dateToClinicalTime(clinicalTimeToDate(time)).toString()).toBe(value);
    }
  });

  it('no debe depender de la zona horaria del proceso', () => {
    const original = process.env['TZ'];
    try {
      process.env['TZ'] = 'America/Santiago';
      const time = ClinicalTime.parse('2030-04-06T23:30');
      expect(dateToClinicalTime(clinicalTimeToDate(time)).toString()).toBe('2030-04-06T23:30');
    } finally {
      process.env['TZ'] = original;
    }
  });

  it('debe rechazar instantes con segundos o milisegundos', () => {
    expect(() => dateToClinicalTime(new Date('2030-01-15T08:05:30.000Z'))).toThrow(
      PersistedRecordError,
    );
    expect(() => dateToClinicalTime(new Date('2030-01-15T08:05:00.500Z'))).toThrow(
      PersistedRecordError,
    );
  });

  it('debe hacer round-trip de entradas aceptadas y rechazadas', () => {
    const rejected = entry({ outcome: 'REJECTED', rejectionCode: 'INVALID_TRANSITION' });
    for (const original of [entry(), rejected]) {
      const back = fromProcessedEventRow(toProcessedEventRow(original));
      expect({ ...back, occurredAt: back.occurredAt.toString() }).toEqual({
        ...original,
        occurredAt: original.occurredAt.toString(),
      });
    }
  });

  it('debe informar filas incoherentes sin corregirlas', () => {
    expect(() => fromProcessedEventRow(row({ rejectionCode: 'DESCONOCIDO' }))).toThrow(
      /Código de rechazo desconocido/,
    );
    expect(() => fromProcessedEventRow(row({ outcome: 'REJECTED' }))).toThrow(/incoherente/);
    expect(() =>
      fromProcessedEventRow(row({ outcome: 'ACCEPTED', rejectionCode: 'INVALID_TRANSITION' })),
    ).toThrow(/incoherente/);
  });
});
