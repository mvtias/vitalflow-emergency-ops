import type { Prisma, SaturationAlert as SaturationAlertRow } from '@prisma/client';
import type { SaturationAlert } from '../../../domain/alerts/saturation-policy';
import { ClinicalTime } from '../../../domain/value-objects/clinical-time';
import { patientId } from '../../../domain/value-objects/identifiers';
import { TriageCategory } from '../../../domain/value-objects/triage-category';
import {
  PersistedSaturationAlertError,
  PrismaSaturationAlertStore,
  SATURATION_EVALUATION_LOCK_KEY,
  fromSaturationAlertRow,
} from './prisma-saturation-alert.store';

/** Contrato con Prisma sin base de datos; el comportamiento real se prueba en `tests/persistence/`. */
const alert: SaturationAlert = {
  at: ClinicalTime.parse('2030-01-15T08:00'),
  category: TriageCategory.of(3),
  waitingCount: 2,
  threshold: 2,
  cooldownMinutes: 60,
  patientIds: [patientId('PAC-T01'), patientId('PAC-T02')],
  reason: 'alerta sintética',
};

const row = (overrides: Partial<SaturationAlertRow> = {}): SaturationAlertRow => ({
  sequence: BigInt(7),
  at: new Date('2030-01-15T08:00:00.000Z'),
  category: 3,
  waitingCount: 2,
  threshold: 2,
  cooldownMinutes: 60,
  patientIds: ['PAC-T01', 'PAC-T02'],
  reason: 'alerta sintética',
  ...overrides,
});

function fakeDb(rows: SaturationAlertRow[]) {
  const calls: { op: string; args: unknown }[] = [];
  const db = {
    $executeRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ op: 'lock', args: { sql: strings.join('?'), values } });
      return Promise.resolve(1);
    },
    saturationAlert: {
      findFirst: (args: unknown) => {
        calls.push({ op: 'findFirst', args });
        return Promise.resolve(rows.at(-1) ?? null);
      },
      findMany: (args: unknown) => {
        calls.push({ op: 'findMany', args });
        return Promise.resolve(rows);
      },
      create: (args: unknown) => {
        calls.push({ op: 'create', args });
        return Promise.resolve();
      },
    },
  };
  return { db: db as unknown as Prisma.TransactionClient, calls };
}

describe('PrismaSaturationAlertStore (contrato con Prisma)', () => {
  it('latest toma el bloqueo de evaluación antes de leer la última alerta', async () => {
    const { db, calls } = fakeDb([row()]);
    expect(await new PrismaSaturationAlertStore(db).latest()).toEqual(alert);
    expect(calls).toEqual([
      {
        op: 'lock',
        args: {
          sql: 'SELECT pg_advisory_xact_lock(?::bigint)',
          values: [SATURATION_EVALUATION_LOCK_KEY],
        },
      },
      { op: 'findFirst', args: { orderBy: { at: 'desc' } } },
    ]);
  });

  it('latest devuelve null sin alertas previas', async () => {
    expect(await new PrismaSaturationAlertStore(fakeDb([]).db).latest()).toBeNull();
  });

  it('append inserta todas las columnas de la evidencia', async () => {
    const { db, calls } = fakeDb([]);
    await new PrismaSaturationAlertStore(db).append(alert);
    expect(calls).toEqual([
      {
        op: 'create',
        args: {
          data: {
            at: new Date('2030-01-15T08:00:00.000Z'),
            category: 3,
            waitingCount: 2,
            threshold: 2,
            cooldownMinutes: 60,
            patientIds: ['PAC-T01', 'PAC-T02'],
            reason: 'alerta sintética',
          },
        },
      },
    ]);
  });

  it('list devuelve las alertas en orden cronológico', async () => {
    const { db, calls } = fakeDb([row()]);
    expect(await new PrismaSaturationAlertStore(db).list()).toEqual([alert]);
    expect(calls).toEqual([{ op: 'findMany', args: { orderBy: { at: 'asc' } } }]);
  });
});

describe('Mapeo de filas de alertas de saturación', () => {
  it.each<[string, Partial<SaturationAlertRow>]>([
    ['patient_ids que no es lista', { patientIds: { a: 1 } }],
    ['patient_ids con valores no textuales', { patientIds: ['PAC-T01', 2] }],
    ['patient_ids distinto del conteo', { patientIds: ['PAC-T01'] }],
    ['identificador inválido', { patientIds: ['PAC-T01', ''] }],
    ['hora con segundos', { at: new Date('2030-01-15T08:00:30.000Z') }],
    ['categoría fuera de rango', { category: 9 }],
  ])('informa %s como error de infraestructura', (_caso, overrides) => {
    expect(() => fromSaturationAlertRow(row(overrides))).toThrow(PersistedSaturationAlertError);
  });

  it('propaga errores inesperados sin reinterpretarlos', () => {
    const broken = row();
    Object.defineProperty(broken, 'patientIds', {
      get: () => {
        throw new TypeError('fallo inesperado');
      },
    });
    expect(() => fromSaturationAlertRow(broken)).toThrow(TypeError);
  });
});
