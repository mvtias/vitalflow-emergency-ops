import type { AuditEntry as AuditEntryRow } from '@prisma/client';
import { eventId, patientId } from '../../../domain/value-objects/identifiers';
import {
  PersistedAuditEntryError,
  PrismaAuditTrailReader,
  fromAuditEntryRow,
} from './prisma-audit-trail.reader';

const row = (overrides: Partial<AuditEntryRow>): AuditEntryRow => ({
  sequence: 1n,
  kind: 'STATE_CHANGED',
  at: new Date('2030-01-15T08:00:00.000Z'),
  patientId: 'PAC-T01',
  eventId: 'EV-T01',
  reason: 'r',
  details: { a: 1, b: 'x', c: true, d: null },
  ...overrides,
});

describe('fromAuditEntryRow (VF-012)', () => {
  it('mapea una fila válida', () => {
    expect(fromAuditEntryRow(row({}))).toMatchObject({
      sequence: 1,
      kind: 'STATE_CHANGED',
      patientId: 'PAC-T01',
      eventId: 'EV-T01',
      details: { a: 1, b: 'x', c: true, d: null },
    });
    expect(fromAuditEntryRow(row({ patientId: null, eventId: null }))).toMatchObject({
      patientId: null,
      eventId: null,
    });
  });

  it.each([
    ['details no objeto', row({ details: [] }), 'objeto'],
    ['details nulo', row({ details: null }), 'objeto'],
    ['detalle compuesto', row({ details: { a: { b: 1 } } }), 'details.a'],
    ['tipo desconocido', row({ kind: 'OTRO' }), 'tipo desconocido'],
    ['identificador inválido', row({ patientId: '' }), 'auditoría persistida'],
  ])('%s es un error de infraestructura', (_label, input, message) => {
    expect(() => fromAuditEntryRow(input)).toThrow(PersistedAuditEntryError);
    expect(() => fromAuditEntryRow(input)).toThrow(message);
  });

  it('propaga errores inesperados sin envolverlos', () => {
    const broken = row({});
    Object.defineProperty(broken, 'at', {
      get: () => {
        throw new TypeError('inesperado');
      },
    });
    expect(() => fromAuditEntryRow(broken)).toThrow(TypeError);
  });
});

describe('PrismaAuditTrailReader (contrato con Prisma)', () => {
  function fakeDb(rows: AuditEntryRow[]) {
    const calls: unknown[] = [];
    const db = {
      auditEntry: {
        findMany: (args: unknown) => {
          calls.push(args);
          return Promise.resolve(rows);
        },
      },
    } as unknown as ConstructorParameters<typeof PrismaAuditTrailReader>[0];
    return { db, calls };
  }

  it('traduce el filtro completo y el límite a una consulta ordenada por secuencia', async () => {
    const { db, calls } = fakeDb([row({})]);
    const entries = await new PrismaAuditTrailReader(db).find(
      { patientId: patientId('PAC-T01'), eventId: eventId('EV-T01'), kinds: ['STATE_CHANGED'] },
      5,
    );
    expect(entries).toHaveLength(1);
    expect(calls).toEqual([
      {
        where: { patientId: 'PAC-T01', eventId: 'EV-T01', kind: { in: ['STATE_CHANGED'] } },
        orderBy: { sequence: 'asc' },
        take: 5,
      },
    ]);
  });

  it('sin filtro ni límite consulta todo en orden', async () => {
    const { db, calls } = fakeDb([]);
    await new PrismaAuditTrailReader(db).find({});
    expect(calls).toEqual([{ where: {}, orderBy: { sequence: 'asc' } }]);
  });
});
