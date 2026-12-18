import { Prisma, type PrismaClient } from '@prisma/client';
import type { TransactionalPorts } from '../../../application/ports/unit-of-work.port';
import { episodeIn } from '../../../domain/testing/episode-states.fixture';
import { syntheticEvent as ev } from '../../../domain/testing/synthetic-events.fixture';
import { ClinicalTime } from '../../../domain/value-objects/clinical-time';
import { eventId, patientId } from '../../../domain/value-objects/identifiers';
import { toEpisodeData } from './patient-episode.mapper';
import { PrismaAuditLog } from './prisma-audit.log';
import {
  ConcurrentEpisodeModificationError,
  PrismaPatientEpisodeRepository,
} from './prisma-patient-episode.repository';
import { PrismaUnitOfWork } from './prisma-unit-of-work';
import { PrismaWaitingEpisodesReader } from './prisma-waiting-episodes.reader';

/**
 * Contrato con Prisma sin base de datos. El comportamiento real (transacciones, locks, versiones,
 * rollback) se prueba contra PostgreSQL en `tests/persistence/`.
 */
function fakeDb(counts: { create?: number; update?: number } = {}) {
  const calls: { op: string; args: unknown }[] = [];
  const row = { ...toEpisodeData(episodeIn('WAITING_CARE').toSnapshot()), version: 3 };
  const db = {
    patientEpisode: {
      findUnique: (args: unknown) => {
        calls.push({ op: 'findUnique', args });
        return Promise.resolve(row);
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
    auditEntry: {
      create: (args: unknown) => {
        calls.push({ op: 'audit', args });
        return Promise.resolve();
      },
    },
  };
  return { db: db as unknown as Prisma.TransactionClient, calls };
}

describe('PrismaPatientEpisodeRepository (contrato con Prisma)', () => {
  it('debe insertar un episodio nuevo con versión 1 y ON CONFLICT DO NOTHING', async () => {
    const { db, calls } = fakeDb();
    await new PrismaPatientEpisodeRepository(db).save(episodeIn('AWAITING_TRIAGE'));
    expect(calls).toEqual([
      {
        op: 'createMany',
        args: {
          data: [{ ...toEpisodeData(episodeIn('AWAITING_TRIAGE').toSnapshot()), version: 1 }],
          skipDuplicates: true,
        },
      },
    ]);
  });

  it('debe informar la creación concurrente de un episodio existente', async () => {
    const { db } = fakeDb({ create: 0 });
    await expect(
      new PrismaPatientEpisodeRepository(db).save(episodeIn('AWAITING_TRIAGE')),
    ).rejects.toThrow(ConcurrentEpisodeModificationError);
  });

  it('debe actualizar con la versión leída, sin tocar episodios cerrados, e incrementarla', async () => {
    const { db, calls } = fakeDb();
    const repository = new PrismaPatientEpisodeRepository(db);
    const episode = await repository.findByPatientId(patientId('PAC-T50'));
    episode!.apply(ev.inicioAtencion('PAC-T50', '08:30'));

    await repository.save(episode!);
    await repository.save(episode!);

    const updates = calls.filter((c) => c.op === 'updateMany').map((c) => c.args);
    expect(updates).toMatchObject([
      {
        where: {
          patientId: 'PAC-T50',
          version: 3,
          status: { notIn: ['DISCHARGED', 'HOSPITALIZED'] },
        },
        data: { status: 'IN_CARE', version: 4 },
      },
      { where: { version: 4 }, data: { version: 5 } },
    ]);
  });

  it('debe informar una versión obsoleta o un episodio cerrado sin perder la actualización', async () => {
    const { db } = fakeDb({ update: 0 });
    const repository = new PrismaPatientEpisodeRepository(db);
    const episode = await repository.findByPatientId(patientId('PAC-T50'));
    await expect(repository.save(episode!)).rejects.toThrow(/versión 3 ya no está vigente/);
  });

  it('debe devolver una instancia nueva en cada lectura', async () => {
    const repository = new PrismaPatientEpisodeRepository(fakeDb().db);
    const [a, b] = [
      await repository.findByPatientId(patientId('PAC-T50')),
      await repository.findByPatientId(patientId('PAC-T50')),
    ];
    expect(a).not.toBe(b);
  });

  it('debe devolver null si el paciente no tiene episodio', async () => {
    const { db } = fakeDb();
    (db.patientEpisode as unknown as { findUnique: () => Promise<null> }).findUnique = () =>
      Promise.resolve(null);
    expect(await new PrismaPatientEpisodeRepository(db).findByPatientId(patientId('X'))).toBeNull();
  });
});

describe('PrismaAuditLog (contrato con Prisma)', () => {
  it('debe insertar solo los campos de AuditEntry', async () => {
    const { db, calls } = fakeDb();
    await new PrismaAuditLog(db).append({
      kind: 'EVENT_REJECTED',
      at: ClinicalTime.parse('2030-01-15T08:00'),
      patientId: patientId('PAC-T50'),
      eventId: eventId('EV-T001'),
      reason: 'motivo',
      details: { code: 'INVALID_TRANSITION', rawEventId: null },
    });
    expect(calls).toEqual([
      {
        op: 'audit',
        args: {
          data: {
            kind: 'EVENT_REJECTED',
            at: new Date('2030-01-15T08:00:00.000Z'),
            patientId: 'PAC-T50',
            eventId: 'EV-T001',
            reason: 'motivo',
            details: { code: 'INVALID_TRANSITION', rawEventId: null },
          },
        },
      },
    ]);
  });
});

describe('PrismaUnitOfWork (contrato con Prisma)', () => {
  function fakeClient() {
    const options: unknown[] = [];
    const client = {
      $transaction: (work: (tx: Prisma.TransactionClient) => Promise<unknown>, opts: unknown) => {
        options.push(opts);
        return work(fakeDb().db);
      },
    };
    return { client: client as unknown as PrismaClient, options };
  }

  it('debe entregar los tres puertos sobre el mismo cliente transaccional', async () => {
    const { client, options } = fakeClient();
    let ports: TransactionalPorts | undefined;
    await new PrismaUnitOfWork(client).run((p) => {
      ports = p;
      return Promise.resolve();
    });
    expect(ports).toBeDefined();
    expect(options).toEqual([{ isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }]);
  });

  it('debe aplicar los tiempos máximos configurados', async () => {
    const { client, options } = fakeClient();
    await new PrismaUnitOfWork(client, { timeoutMs: 9000, maxWaitMs: 3000 }).run(() =>
      Promise.resolve(),
    );
    expect(options).toEqual([{ isolationLevel: 'ReadCommitted', timeout: 9000, maxWait: 3000 }]);
  });
});

describe('PrismaWaitingEpisodesReader (contrato con Prisma)', () => {
  it('debe filtrar WAITING_CARE en la base y mapear con el mapeador de VF-005', async () => {
    const calls: unknown[] = [];
    const row = { ...toEpisodeData(episodeIn('WAITING_CARE').toSnapshot()), version: 2 };
    const db = {
      patientEpisode: {
        findMany: (args: unknown) => {
          calls.push(args);
          return Promise.resolve([row]);
        },
      },
    } as unknown as Prisma.TransactionClient;

    const episodes = await new PrismaWaitingEpisodesReader(db).findWaiting();

    expect(calls).toEqual([{ where: { status: 'WAITING_CARE' }, orderBy: { patientId: 'asc' } }]);
    expect(episodes.map((e) => e.status)).toEqual(['WAITING_CARE']);
  });
});
