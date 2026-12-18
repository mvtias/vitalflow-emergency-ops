import type { PrismaClient } from '@prisma/client';
import type { ProcessedEventEntry } from '../../apps/api/src/application/ports/processed-event-store.port';
import { classifyRepeatedEvent } from '../../apps/api/src/domain/events/idempotency';
import { ClinicalTime } from '../../apps/api/src/domain/value-objects/clinical-time';
import { eventId, patientId } from '../../apps/api/src/domain/value-objects/identifiers';
import { PrismaProcessedEventStore } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-processed-event.store';
import {
  createMigratedSchema,
  describeWithDatabase,
  dropTestSchema,
  newClient,
} from './test-database';

const entry = (overrides: Partial<ProcessedEventEntry> = {}): ProcessedEventEntry => ({
  eventId: eventId('EV-T001'),
  patientId: patientId('PAC-T01'),
  occurredAt: ClinicalTime.parse('2030-01-15T08:05'),
  fingerprint: '{"event_id":"EV-T001","tipo":"llegada"}',
  outcome: 'ACCEPTED',
  rejectionCode: null,
  ...overrides,
});

/** Compara entradas convirtiendo `ClinicalTime` a su forma oficial. */
const plain = (e: ProcessedEventEntry | null) =>
  e === null ? null : { ...e, occurredAt: e.occurredAt.toString() };

/**
 * Espera a que una sesión concreta esté bloqueada por un lock.
 * Filtrar por `pid` evita falsos positivos de otras conexiones/suites en la misma base.
 */
async function waitForSessionLockWait(observer: PrismaClient, sessionPid: number): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const rows = await observer.$queryRaw<{ waiting: boolean }[]>`
      SELECT (wait_event_type = 'Lock') AS waiting
      FROM pg_stat_activity
      WHERE pid = ${sessionPid} AND datname = current_database()`;
    if (rows[0]?.waiting === true) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`La sesión ${sessionPid} nunca quedó esperando el lock de la primera inserción.`);
}

/** Cliente con pool de 1 conexión: `pg_backend_pid()` identifica la sesión de las transacciones. */
function newSingleConnectionClient(url: string): PrismaClient {
  const withLimit = new URL(url);
  withLimit.searchParams.set('connection_limit', '1');
  return newClient(withLimit.toString());
}

async function backendPid(client: PrismaClient): Promise<number> {
  const rows = await client.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
  const pid = rows[0]?.pid;
  if (pid === undefined) {
    throw new Error('No se pudo obtener pg_backend_pid() del cliente.');
  }
  return pid;
}

describeWithDatabase('PrismaProcessedEventStore sobre PostgreSQL real (VF-004)', (baseUrl) => {
  let schema: string;
  let url: string;
  let client: PrismaClient;
  let store: PrismaProcessedEventStore;

  beforeAll(async () => {
    ({ schema, url } = await createMigratedSchema(baseUrl()));
    client = newClient(url);
    store = new PrismaProcessedEventStore(client);
  });

  afterAll(async () => {
    await client?.$disconnect();
    if (schema !== undefined) {
      await dropTestSchema(baseUrl(), schema);
    }
  });

  beforeEach(async () => {
    await client.processedEvent.deleteMany();
  });

  it('debe insertar un evento nuevo y consultarlo', async () => {
    expect(await store.insertIfAbsent(entry())).toBe('INSERTED');
    expect(plain(await store.findById(eventId('EV-T001')))).toEqual(plain(entry()));
  });

  it('debe devolver null para un evento no registrado', async () => {
    expect(await store.findById(eventId('EV-T404'))).toBeNull();
  });

  it('debe informar un duplicado idéntico sin crear otra fila', async () => {
    await store.insertIfAbsent(entry());
    expect(await store.insertIfAbsent(entry())).toBe('ALREADY_EXISTS');

    const stored = await store.findById(eventId('EV-T001'));
    expect(classifyRepeatedEvent(stored!.fingerprint, entry().fingerprint)).toBe('DUPLICATE');
    expect(await client.processedEvent.count()).toBe(1);
  });

  it('debe detectar un conflicto de contenido y conservar el registro original', async () => {
    await store.insertIfAbsent(entry());
    const conflicting = entry({
      patientId: patientId('PAC-T99'),
      occurredAt: ClinicalTime.parse('2030-01-15T07:00'),
      fingerprint: '{"event_id":"EV-T001","tipo":"alta"}',
      outcome: 'REJECTED',
      rejectionCode: 'INVALID_TRANSITION',
    });

    expect(await store.insertIfAbsent(conflicting)).toBe('ALREADY_EXISTS');

    const stored = await store.findById(eventId('EV-T001'));
    expect(classifyRepeatedEvent(stored!.fingerprint, conflicting.fingerprint)).toBe('CONFLICT');
    expect(plain(stored)).toEqual(plain(entry()));
  });

  it('debe registrar un evento rechazado por estado con su código', async () => {
    const rejected = entry({ outcome: 'REJECTED', rejectionCode: 'TEMPORAL_REGRESSION' });
    expect(await store.insertIfAbsent(rejected)).toBe('INSERTED');
    expect(plain(await store.findById(eventId('EV-T001')))).toEqual(plain(rejected));
  });

  it('no debe sobrescribir el resultado de un rechazado ante su reenvío (Q16)', async () => {
    const rejected = entry({ outcome: 'REJECTED', rejectionCode: 'INVALID_TRANSITION' });
    await store.insertIfAbsent(rejected);

    expect(await store.insertIfAbsent(entry())).toBe('ALREADY_EXISTS');
    expect(plain(await store.findById(eventId('EV-T001')))).toEqual(plain(rejected));
  });

  it('debe conservar los registros tras desconectar y crear un nuevo cliente Prisma', async () => {
    const first = newClient(url);
    await new PrismaProcessedEventStore(first).insertIfAbsent(entry());
    await first.$disconnect();

    const second = newClient(url);
    try {
      const restarted = new PrismaProcessedEventStore(second);
      expect(plain(await restarted.findById(eventId('EV-T001')))).toEqual(plain(entry()));
      expect(await restarted.insertIfAbsent(entry())).toBe('ALREADY_EXISTS');
    } finally {
      await second.$disconnect();
    }
  });

  it('debe hacer round-trip de ClinicalTime sin desplazamiento horario', async () => {
    const times = ['2030-01-15T00:00', '2030-01-15T23:59', '2030-04-06T23:30', '2030-09-07T00:15'];
    for (const [index, value] of times.entries()) {
      await store.insertIfAbsent(
        entry({ eventId: eventId(`EV-T10${index}`), occurredAt: ClinicalTime.parse(value) }),
      );
    }

    for (const [index, value] of times.entries()) {
      const stored = await store.findById(eventId(`EV-T10${index}`));
      expect(stored?.occurredAt.toString()).toBe(value);
    }
    // En la base, la hora de pared se guarda tal cual en una columna sin zona horaria.
    const raw = await client.$queryRaw<{ text: string }[]>`
      SELECT occurred_at::text AS text FROM processed_events ORDER BY event_id`;
    expect(raw.map((r) => r.text)).toEqual(times.map((t) => `${t.replace('T', ' ')}:00`));
  });

  describe('unicidad garantizada por PostgreSQL', () => {
    it('debe aceptar una sola inserción entre muchas concurrentes del mismo event_id', async () => {
      const clients = Array.from({ length: 4 }, () => newClient(url));
      try {
        const attempts = Array.from({ length: 12 }, (_, i) =>
          new PrismaProcessedEventStore(clients[i % clients.length]!).insertIfAbsent(
            entry({ fingerprint: `huella-${i}` }),
          ),
        );
        const results = await Promise.all(attempts);

        expect(results.filter((r) => r === 'INSERTED')).toHaveLength(1);
        const winner = results.indexOf('INSERTED');
        expect((await store.findById(eventId('EV-T001')))?.fingerprint).toBe(`huella-${winner}`);
        expect(await client.processedEvent.count()).toBe(1);
      } finally {
        await Promise.all(clients.map((c) => c.$disconnect()));
      }
    });

    it('debe esperar a la transacción concurrente y devolver ALREADY_EXISTS si esta confirma', async () => {
      const other = newSingleConnectionClient(url);
      const otherPid = await backendPid(other);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      try {
        let firstInserted!: () => void;
        const inserted = new Promise<void>((resolve) => (firstInserted = resolve));

        const first = client.$transaction(async (tx) => {
          const result = await new PrismaProcessedEventStore(tx).insertIfAbsent(entry());
          firstInserted();
          await gate;
          return result;
        });
        await inserted;

        const second = other.$transaction(async (tx) => {
          const txStore = new PrismaProcessedEventStore(tx);
          const result = await txStore.insertIfAbsent(entry({ fingerprint: 'segunda' }));
          // La transacción sigue utilizable: ON CONFLICT DO NOTHING no la aborta.
          const seen = await txStore.findById(eventId('EV-T001'));
          return { result, fingerprint: seen?.fingerprint };
        });

        await waitForSessionLockWait(client, otherPid);
        release();

        expect(await first).toBe('INSERTED');
        expect(await second).toEqual({
          result: 'ALREADY_EXISTS',
          fingerprint: entry().fingerprint,
        });
      } finally {
        release?.();
        await other.$disconnect();
      }
    });

    it('debe permitir la inserción concurrente si la primera transacción hace rollback', async () => {
      const other = newSingleConnectionClient(url);
      const otherPid = await backendPid(other);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      try {
        let firstInserted!: () => void;
        const inserted = new Promise<void>((resolve) => (firstInserted = resolve));

        const first = client.$transaction(async (tx) => {
          await new PrismaProcessedEventStore(tx).insertIfAbsent(entry());
          firstInserted();
          await gate;
          throw new Error('rollback intencional');
        });
        await inserted;

        const second = other.$transaction((tx) =>
          new PrismaProcessedEventStore(tx).insertIfAbsent(entry({ fingerprint: 'segunda' })),
        );

        await waitForSessionLockWait(client, otherPid);
        release();

        await expect(first).rejects.toThrow('rollback intencional');
        expect(await second).toBe('INSERTED');
        expect((await store.findById(eventId('EV-T001')))?.fingerprint).toBe('segunda');
      } finally {
        release?.();
        await other.$disconnect();
      }
    });
  });

  describe('transacciones', () => {
    it('no debe dejar registro si la transacción hace rollback', async () => {
      await expect(
        client.$transaction(async (tx) => {
          await new PrismaProcessedEventStore(tx).insertIfAbsent(entry());
          throw new Error('falla posterior en la unidad de trabajo');
        }),
      ).rejects.toThrow('falla posterior');

      expect(await store.findById(eventId('EV-T001'))).toBeNull();
    });

    it('debe seguir usando la transacción después de un duplicado', async () => {
      const result = await client.$transaction(async (tx) => {
        const txStore = new PrismaProcessedEventStore(tx);
        const first = await txStore.insertIfAbsent(entry());
        const again = await txStore.insertIfAbsent(entry({ fingerprint: 'otra' }));
        const next = await txStore.insertIfAbsent(entry({ eventId: eventId('EV-T002') }));
        return [first, again, next];
      });

      expect(result).toEqual(['INSERTED', 'ALREADY_EXISTS', 'INSERTED']);
      expect(await client.processedEvent.count()).toBe(2);
    });
  });

  describe('restricciones de integridad de la tabla', () => {
    it('debe rechazar instantes con precisión menor a un minuto', async () => {
      await expect(client.$executeRaw`
        INSERT INTO processed_events (event_id, patient_id, occurred_at, fingerprint, outcome)
        VALUES ('EV-T900', 'PAC-T01', '2030-01-15 08:05:30', 'h', 'ACCEPTED')`).rejects.toThrow(
        /processed_events_occurred_at_minute_check/,
      );
    });

    it('debe exigir coherencia entre resultado y código de rechazo', async () => {
      await expect(client.$executeRaw`
        INSERT INTO processed_events (event_id, patient_id, occurred_at, fingerprint, outcome)
        VALUES ('EV-T901', 'PAC-T01', '2030-01-15 08:05', 'h', 'REJECTED')`).rejects.toThrow(
        /processed_events_rejection_code_check/,
      );
      await expect(client.$executeRaw`
        INSERT INTO processed_events
          (event_id, patient_id, occurred_at, fingerprint, outcome, rejection_code)
        VALUES ('EV-T902', 'PAC-T01', '2030-01-15 08:05', 'h', 'ACCEPTED', 'INVALID_TRANSITION')`).rejects.toThrow(
        /processed_events_rejection_code_check/,
      );
    });

    it('debe rechazar una segunda fila con el mismo event_id insertada sin el adaptador', async () => {
      await store.insertIfAbsent(entry());
      await expect(client.$executeRaw`
        INSERT INTO processed_events (event_id, patient_id, occurred_at, fingerprint, outcome)
        VALUES ('EV-T001', 'PAC-T01', '2030-01-15 08:05', 'otra', 'ACCEPTED')`).rejects.toThrow(
        /23505/, // unique_violation de PostgreSQL
      );
    });
  });
});
