import type { Prisma, ProcessedEvent } from '@prisma/client';
import { ClinicalTime } from '../../../domain/value-objects/clinical-time';
import { eventId, patientId } from '../../../domain/value-objects/identifiers';
import { PrismaProcessedEventStore } from './prisma-processed-event.store';
import { toProcessedEventRow } from './processed-event.mapper';

/**
 * Prueba unitaria del contrato con Prisma (sin base de datos). El comportamiento real sobre
 * PostgreSQL —unicidad, carreras, transacciones, reinicios— se prueba en
 * `tests/persistence/prisma-processed-event-store.integration-spec.ts`.
 */
function fakeClient(rows: Map<string, ProcessedEvent>) {
  const calls: unknown[] = [];
  const client = {
    processedEvent: {
      findUnique: ({ where }: { where: { eventId: string } }) =>
        Promise.resolve(rows.get(where.eventId) ?? null),
      createMany: (args: { data: ProcessedEvent[]; skipDuplicates: boolean }) => {
        calls.push(args);
        const [data] = args.data;
        if (data === undefined || rows.has(data.eventId)) {
          return Promise.resolve({ count: 0 });
        }
        rows.set(data.eventId, data);
        return Promise.resolve({ count: 1 });
      },
    },
  };
  return { client: client as unknown as Prisma.TransactionClient, calls };
}

const entry = {
  eventId: eventId('EV-T001'),
  patientId: patientId('PAC-T01'),
  occurredAt: ClinicalTime.parse('2030-01-15T08:05'),
  fingerprint: 'huella',
  outcome: 'ACCEPTED' as const,
  rejectionCode: null,
};

describe('PrismaProcessedEventStore (contrato con Prisma)', () => {
  it('debe insertar con ON CONFLICT DO NOTHING y traducir el conteo', async () => {
    const { client, calls } = fakeClient(new Map());
    const store = new PrismaProcessedEventStore(client);

    expect(await store.insertIfAbsent(entry)).toBe('INSERTED');
    expect(await store.insertIfAbsent({ ...entry, fingerprint: 'otra' })).toBe('ALREADY_EXISTS');
    expect(calls).toEqual([
      { data: [toProcessedEventRow(entry)], skipDuplicates: true },
      { data: [toProcessedEventRow({ ...entry, fingerprint: 'otra' })], skipDuplicates: true },
    ]);
  });

  it('debe devolver null si el evento no existe y la entrada mapeada si existe', async () => {
    const rows = new Map([[entry.eventId as string, toProcessedEventRow(entry)]]);
    const store = new PrismaProcessedEventStore(fakeClient(rows).client);

    expect(await store.findById(eventId('EV-T999'))).toBeNull();
    expect((await store.findById(entry.eventId))?.fingerprint).toBe('huella');
  });
});
