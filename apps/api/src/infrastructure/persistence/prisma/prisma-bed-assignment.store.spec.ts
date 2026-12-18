import type { BedAssignment as BedAssignmentRow, Prisma } from '@prisma/client';
import { BedAssignmentStatus } from '../../../domain/beds/bed-assignment';
import { patientId } from '../../../domain/value-objects/identifiers';
import {
  ConcurrentBedAssignmentModificationError,
  PersistedBedAssignmentError,
  PrismaBedAssignmentStore,
  fromBedAssignmentRow,
} from './prisma-bed-assignment.store';

const row = (overrides: Partial<BedAssignmentRow> = {}): BedAssignmentRow => ({
  patientId: 'PAC-T501',
  status: 'PENDING_BOX',
  idempotencyKey: 'asignacion-PAC-T501',
  box: null,
  attempts: 3,
  lastFailure: 'TIMEOUT',
  source: 'CONNECTOR',
  updatedAt: new Date('2030-01-15T10:00:00.000Z'),
  version: 1,
  ...overrides,
});

describe('fromBedAssignmentRow (VF-021)', () => {
  it('reconstruye un pendiente y un asignado', () => {
    expect(fromBedAssignmentRow(row())).toMatchObject({
      status: BedAssignmentStatus.PENDING_BOX,
      box: null,
      lastFailure: 'TIMEOUT',
      attempts: 3,
      source: 'CONNECTOR',
    });
    expect(fromBedAssignmentRow(row()).updatedAt.toString()).toBe('2030-01-15T10:00');
    expect(
      fromBedAssignmentRow(
        row({ status: 'ASSIGNED', box: 'BOX-1', lastFailure: null, source: 'RECONCILIATION' }),
      ),
    ).toMatchObject({ status: BedAssignmentStatus.ASSIGNED, box: 'BOX-1', lastFailure: null });
  });

  it.each<[string, Partial<BedAssignmentRow>]>([
    ['source desconocido', { source: 'MANUAL' }],
    ['asignado sin box', { status: 'ASSIGNED', box: null, lastFailure: null }],
    ['asignado con falla', { status: 'ASSIGNED', box: 'BOX-1', lastFailure: 'TIMEOUT' }],
    ['pendiente con box', { box: 'BOX-1' }],
    ['pendiente sin causa conocida', { lastFailure: 'OTRA' }],
    ['identificador inválido', { patientId: '' }],
    ['instante con segundos', { updatedAt: new Date('2030-01-15T10:00:30.000Z') }],
  ])('una fila inválida (%s) es un error de infraestructura', (_case, overrides) => {
    expect(() => fromBedAssignmentRow(row(overrides))).toThrow(PersistedBedAssignmentError);
  });

  it('otros errores se propagan sin envolver', () => {
    const broken = row();
    Object.defineProperty(broken, 'attempts', {
      get: () => {
        throw new TypeError('lectura rota');
      },
    });
    expect(() => fromBedAssignmentRow(broken)).toThrow(TypeError);
  });
});

/** Contrato con Prisma sin base de datos; el comportamiento real se prueba en `tests/persistence/`. */
function fakeDb(found: BedAssignmentRow | null, counts: { create?: number; update?: number } = {}) {
  const calls: { op: string; args: unknown }[] = [];
  const db = {
    bedAssignment: {
      findUnique: (args: unknown) => {
        calls.push({ op: 'findUnique', args });
        return Promise.resolve(found);
      },
      findMany: (args: unknown) => {
        calls.push({ op: 'findMany', args });
        return Promise.resolve(found === null ? [] : [found]);
      },
      createMany: (args: unknown) => {
        calls.push({ op: 'createMany', args });
        return Promise.resolve({ count: counts.create ?? 1 });
      },
      updateMany: (args: unknown) => {
        calls.push({ op: 'updateMany', args });
        return Promise.resolve({ count: counts.update ?? 1 });
      },
    },
  };
  return { db: db as unknown as Prisma.TransactionClient, calls };
}

describe('PrismaBedAssignmentStore (contrato con Prisma)', () => {
  const patient = patientId('PAC-T501');

  it('inserta un registro nuevo con versión 1 y ON CONFLICT DO NOTHING; luego actualiza por versión', async () => {
    const { db, calls } = fakeDb(null);
    const store = new PrismaBedAssignmentStore(db);
    expect(await store.findByPatientId(patient)).toBeNull();
    const record = fromBedAssignmentRow(row());

    await store.save(record);
    await store.save({ ...record, attempts: 1 });

    expect(calls.map((c) => c.op)).toEqual(['findUnique', 'createMany', 'updateMany']);
    expect(calls[1]?.args).toMatchObject({
      data: [{ patientId: 'PAC-T501', status: 'PENDING_BOX', version: 1 }],
      skipDuplicates: true,
    });
    expect(calls[2]?.args).toMatchObject({
      where: { patientId: 'PAC-T501', version: 1 },
      data: { attempts: 1, version: 2, updatedAt: new Date('2030-01-15T10:00:00.000Z') },
    });
  });

  it('informa la creación concurrente de un registro existente', async () => {
    const { db } = fakeDb(null, { create: 0 });
    await expect(
      new PrismaBedAssignmentStore(db).save(fromBedAssignmentRow(row())),
    ).rejects.toThrow(ConcurrentBedAssignmentModificationError);
  });

  it('recuerda la versión leída (también desde findPending) e informa una versión vencida', async () => {
    const { db, calls } = fakeDb(row({ version: 4 }), { update: 0 });
    const store = new PrismaBedAssignmentStore(db);
    const [pending] = await store.findPending();

    await expect(store.save(pending!)).rejects.toThrow(/versión 4 ya no está vigente/);
    expect(calls[0]).toEqual({
      op: 'findMany',
      args: { where: { status: 'PENDING_BOX' }, orderBy: { patientId: 'asc' } },
    });
    expect(calls[1]?.args).toMatchObject({ where: { version: 4 } });
    expect(await store.findByPatientId(patient)).toEqual(pending);
  });
});
