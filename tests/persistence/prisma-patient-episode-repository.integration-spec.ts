import type { PrismaClient } from '@prisma/client';
import type { PatientEpisodeSnapshot } from '../../apps/api/src/domain/patient/patient-episode';
import {
  EPISODE_FIXTURE_STATES,
  episodeIn,
} from '../../apps/api/src/domain/testing/episode-states.fixture';
import { syntheticEvent as ev } from '../../apps/api/src/domain/testing/synthetic-events.fixture';
import { patientId } from '../../apps/api/src/domain/value-objects/identifiers';
import {
  ConcurrentEpisodeModificationError,
  PrismaPatientEpisodeRepository,
} from '../../apps/api/src/infrastructure/persistence/prisma/prisma-patient-episode.repository';
import {
  createMigratedSchema,
  describeWithDatabase,
  dropTestSchema,
  newClient,
} from './test-database';

const comparable = (s: PatientEpisodeSnapshot | undefined) =>
  JSON.parse(JSON.stringify(s ?? null)) as unknown;

describeWithDatabase('PrismaPatientEpisodeRepository sobre PostgreSQL real (VF-005)', (baseUrl) => {
  let schema: string;
  let url: string;
  let client: PrismaClient;

  beforeAll(async () => {
    ({ schema, url } = await createMigratedSchema(baseUrl()));
    client = newClient(url);
  });

  afterAll(async () => {
    await client?.$disconnect();
    if (schema !== undefined) {
      await dropTestSchema(baseUrl(), schema);
    }
  });

  beforeEach(async () => {
    await client.patientEpisode.deleteMany();
  });

  it.each(EPISODE_FIXTURE_STATES)(
    'debe persistir y restaurar un episodio %s con su instantánea completa',
    async (state) => {
      const episode = episodeIn(state);
      await new PrismaPatientEpisodeRepository(client).save(episode);

      const restored = await new PrismaPatientEpisodeRepository(client).findByPatientId(
        patientId('PAC-T50'),
      );
      expect(comparable(restored?.toSnapshot())).toEqual(comparable(episode.toSnapshot()));
    },
  );

  it('debe guardar la hora de pared sin desplazamientos ni pérdida de la evidencia de escalamiento', async () => {
    await new PrismaPatientEpisodeRepository(client).save(episodeIn('HOSPITALIZED'));
    const [raw] = await client.$queryRaw<
      { arrived: string; escalated: string; closed: string; reason: string }[]
    >`SELECT arrived_at::text AS arrived, escalated_at::text AS escalated, closed_at::text AS closed,
             escalation_reason AS reason
      FROM patient_episodes`;
    expect(raw).toEqual({
      arrived: '2030-01-15 07:50:00',
      escalated: '2030-01-15 12:01:00',
      closed: '2030-01-15 13:00:00',
      reason: 'Evidencia sintética de prueba.',
    });
  });

  it('debe restaurar el episodio después de reconectar Prisma', async () => {
    const first = newClient(url);
    await new PrismaPatientEpisodeRepository(first).save(episodeIn('IN_CARE'));
    await first.$disconnect();

    const second = newClient(url);
    try {
      const restored = await new PrismaPatientEpisodeRepository(second).findByPatientId(
        patientId('PAC-T50'),
      );
      expect(comparable(restored?.toSnapshot())).toEqual(
        comparable(episodeIn('IN_CARE').toSnapshot()),
      );
    } finally {
      await second.$disconnect();
    }
  });

  describe('actualizaciones concurrentes incompatibles', () => {
    it('debe rechazar la segunda escritura basada en una versión obsoleta y conservar la primera', async () => {
      await new PrismaPatientEpisodeRepository(client).save(episodeIn('WAITING_CARE'));
      const repoA = new PrismaPatientEpisodeRepository(client);
      const repoB = new PrismaPatientEpisodeRepository(client);
      const a = await repoA.findByPatientId(patientId('PAC-T50'));
      const b = await repoB.findByPatientId(patientId('PAC-T50'));

      a!.apply(ev.inicioAtencion('PAC-T50', '08:30', 'BOX-1'));
      await repoA.save(a!);
      b!.apply(ev.inicioAtencion('PAC-T50', '08:40', 'BOX-2'));

      await expect(repoB.save(b!)).rejects.toThrow(ConcurrentEpisodeModificationError);
      const stored = await client.patientEpisode.findUniqueOrThrow({
        where: { patientId: 'PAC-T50' },
      });
      expect(stored).toMatchObject({ careBox: 'BOX-1', version: 2 });
    });

    it('no debe sobrescribir un episodio cerrado aunque la escritura tenga la versión vigente', async () => {
      await new PrismaPatientEpisodeRepository(client).save(episodeIn('DISCHARGED'));
      const repo = new PrismaPatientEpisodeRepository(client);
      const closed = await repo.findByPatientId(patientId('PAC-T50'));

      await expect(repo.save(closed!)).rejects.toThrow(/cerrado/);
      expect(
        await client.patientEpisode.findUniqueOrThrow({ where: { patientId: 'PAC-T50' } }),
      ).toMatchObject({ status: 'DISCHARGED', version: 1 });
    });

    it('debe aceptar una sola creación concurrente del mismo episodio', async () => {
      const results = await Promise.allSettled(
        Array.from({ length: 6 }, () =>
          client.$transaction((tx) =>
            new PrismaPatientEpisodeRepository(tx).save(episodeIn('AWAITING_TRIAGE')),
          ),
        ),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const failed of results.filter((r) => r.status === 'rejected')) {
        expect((failed as PromiseRejectedResult).reason).toBeInstanceOf(
          ConcurrentEpisodeModificationError,
        );
      }
      expect(await client.patientEpisode.count()).toBe(1);
    });
  });
});
