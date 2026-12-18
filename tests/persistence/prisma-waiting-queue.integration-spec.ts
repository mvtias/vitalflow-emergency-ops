import type { PrismaClient } from '@prisma/client';
import type { TargetTimesConfig } from '@vitalflow/shared';
import { ProcessEmergencyEventUseCase } from '../../apps/api/src/application/events/process-emergency-event.use-case';
import {
  GetWaitingQueueUseCase,
  toExternalQueueItem,
} from '../../apps/api/src/application/queue/get-waiting-queue.use-case';
import { TargetTimePolicy } from '../../apps/api/src/domain/policies/target-time-policy';
import { episodeIn } from '../../apps/api/src/domain/testing/episode-states.fixture';
import { syntheticRecord as rec } from '../../apps/api/src/domain/testing/synthetic-events.fixture';
import { ClinicalTime } from '../../apps/api/src/domain/value-objects/clinical-time';
import { ManualClock } from '../../apps/api/src/infrastructure/clock/manual-clock';
import { PrismaPatientEpisodeRepository } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-patient-episode.repository';
import { PrismaUnitOfWork } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-unit-of-work';
import { PrismaWaitingEpisodesReader } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-waiting-episodes.reader';
import {
  createMigratedSchema,
  describeWithDatabase,
  dropTestSchema,
  newClient,
} from './test-database';

const targets = TargetTimePolicy.fromConfig({
  objetivo: { C1: 0, C2: 15, C3: 45, C4: 90, C5: 180 },
} as TargetTimesConfig);

describeWithDatabase('Cola de espera sobre PostgreSQL real (VF-006)', (baseUrl) => {
  let schema: string;
  let client: PrismaClient;

  const queueAt = (hhmm: string) =>
    new GetWaitingQueueUseCase(
      new PrismaWaitingEpisodesReader(client),
      new ManualClock(ClinicalTime.parse(`2030-01-15T${hhmm}`)),
      targets,
    ).execute();

  beforeAll(async () => {
    let url: string;
    ({ schema, url } = await createMigratedSchema(baseUrl()));
    client = newClient(url);

    const engine = new ProcessEmergencyEventUseCase(
      new PrismaUnitOfWork(client),
      new ManualClock(ClinicalTime.parse('2030-01-15T12:00')),
    );
    for (const record of [
      rec.llegada('PAC-T01', '09:00'),
      rec.triage('PAC-T01', '09:05', 4),
      rec.llegada('PAC-T02', '09:10'),
      rec.triage('PAC-T02', '09:12', 2),
      rec.llegada('PAC-T03', '09:20'), // sin triage
      rec.llegada('PAC-T04', '09:00'),
      rec.triage('PAC-T04', '09:01', 1),
      rec.inicioAtencion('PAC-T04', '09:02'), // en atención
      rec.llegada('PAC-T05', '08:00'),
      rec.triage('PAC-T05', '08:01', 5),
      rec.inicioAtencion('PAC-T05', '08:30'),
      rec.alta('PAC-T05', '09:00'), // cerrado
      rec.llegada('PAC-T06', '09:00'),
      rec.triage('PAC-T06', '09:05', 4), // mismo triage y llegada que PAC-T01
    ]) {
      await engine.processRecord(record);
    }
    // Episodio con evidencia de escalamiento existente (sintética; la política es de VF-007).
    await new PrismaPatientEpisodeRepository(client).save(episodeIn('ESCALATED', 'PAC-T07'));
  });

  afterAll(async () => {
    await client?.$disconnect();
    if (schema !== undefined) {
      await dropTestSchema(baseUrl(), schema);
    }
  });

  it('debe proyectar solo los pacientes en espera, en el orden de Q5', async () => {
    const queue = await queueAt('12:30');

    expect(queue.entries.map(toExternalQueueItem)).toEqual([
      { paciente_id: 'PAC-T02', categoria_efectiva: 2, escalada: false },
      { paciente_id: 'PAC-T07', categoria_efectiva: 3, escalada: true },
      { paciente_id: 'PAC-T01', categoria_efectiva: 4, escalada: false },
      { paciente_id: 'PAC-T06', categoria_efectiva: 4, escalada: false },
    ]);
    expect(queue.entries.map((e) => e.placedBy)).toEqual([
      'FIRST',
      'CATEGORY',
      'CATEGORY',
      'PATIENT_ID',
    ]);
    expect(queue.entries[1]).toMatchObject({ targetMinutes: 90, waitingMinutes: 270 });
  });

  it('debe ser determinista y no modificar los episodios persistidos', async () => {
    const before = await client.patientEpisode.findMany({ orderBy: { patientId: 'asc' } });

    const first = await queueAt('12:30');
    const second = await queueAt('12:30');

    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(await client.patientEpisode.findMany({ orderBy: { patientId: 'asc' } })).toEqual(before);
  });

  it('debe rechazar un instante de evaluación anterior a un triage persistido', async () => {
    await expect(queueAt('09:00')).rejects.toThrow(/anterior al triage/);
  });

  it('debe rechazar un instante de evaluación anterior a un escalamiento persistido (Q24)', async () => {
    // Todos los triages son <= 09:12, pero PAC-T07 está escalado a las 12:01.
    await expect(queueAt('12:00')).rejects.toThrow(/anterior al escalamiento de PAC-T07/);
  });
});
