import type { PrismaClient } from '@prisma/client';
import type { TargetTimesConfig } from '@vitalflow/shared';
import { EvaluateEscalationsUseCase } from '../../apps/api/src/application/escalation/evaluate-escalations.use-case';
import { ProcessEmergencyEventUseCase } from '../../apps/api/src/application/events/process-emergency-event.use-case';
import type { AuditLog } from '../../apps/api/src/application/ports/audit-log.port';
import type { PatientEpisodeRepository } from '../../apps/api/src/application/ports/patient-episode.repository.port';
import type { UnitOfWork } from '../../apps/api/src/application/ports/unit-of-work.port';
import {
  GetWaitingQueueUseCase,
  toExternalQueueItem,
} from '../../apps/api/src/application/queue/get-waiting-queue.use-case';
import { EscalationPolicy } from '../../apps/api/src/domain/policies/escalation-policy';
import { TargetTimePolicy } from '../../apps/api/src/domain/policies/target-time-policy';
import { syntheticRecord as rec } from '../../apps/api/src/domain/testing/synthetic-events.fixture';
import { ClinicalTime } from '../../apps/api/src/domain/value-objects/clinical-time';
import { patientId } from '../../apps/api/src/domain/value-objects/identifiers';
import { ManualClock } from '../../apps/api/src/infrastructure/clock/manual-clock';
import { PersistedEpisodeError } from '../../apps/api/src/infrastructure/persistence/prisma/patient-episode.mapper';
import { PrismaAuditLog } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-audit.log';
import {
  ConcurrentEpisodeModificationError,
  PrismaPatientEpisodeRepository,
} from '../../apps/api/src/infrastructure/persistence/prisma/prisma-patient-episode.repository';
import { PrismaProcessedEventStore } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-processed-event.store';
import { PrismaBedAssignmentStore } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-bed-assignment.store';
import { PrismaSaturationAlertStore } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-saturation-alert.store';
import { PrismaUnitOfWork } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-unit-of-work';
import { PrismaWaitingEpisodesReader } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-waiting-episodes.reader';
import {
  createMigratedSchema,
  describeWithDatabase,
  dropTestSchema,
  newClient,
} from './test-database';

// Objetivos sintéticos: umbral C3 = 90, C4 = 180, C5 = 360 minutos.
const targets = TargetTimePolicy.fromConfig({
  unidad: 'minutos',
  objetivo: { C1: 0, C2: 15, C3: 45, C4: 90, C5: 180 },
} as TargetTimesConfig);
const policy = new EscalationPolicy(targets);
const at = (hhmm: string) => ClinicalTime.parse(`2030-01-15T${hhmm}`);

/** Unidad de trabajo sobre una transacción real, con puertos reemplazables para simular fallas. */
function uowWith(
  client: PrismaClient,
  overrides: {
    episodes?: (inner: PatientEpisodeRepository) => PatientEpisodeRepository;
    audit?: (inner: AuditLog) => AuditLog;
  },
): UnitOfWork {
  return {
    run: (work) =>
      client.$transaction((tx) => {
        const episodes = new PrismaPatientEpisodeRepository(tx);
        const audit = new PrismaAuditLog(tx);
        return work({
          processedEvents: new PrismaProcessedEventStore(tx),
          episodes: overrides.episodes?.(episodes) ?? episodes,
          audit: overrides.audit?.(audit) ?? audit,
          waitingEpisodes: new PrismaWaitingEpisodesReader(tx),
          saturationAlerts: new PrismaSaturationAlertStore(tx),
          bedAssignments: new PrismaBedAssignmentStore(tx),
        });
      }),
  };
}

describeWithDatabase('Escalamiento sobre PostgreSQL real (VF-007)', (baseUrl) => {
  let schema: string;
  let client: PrismaClient;
  let engine: ProcessEmergencyEventUseCase;

  const evaluator = (uow: UnitOfWork, hhmm: string) =>
    new EvaluateEscalationsUseCase(
      uow,
      new PrismaWaitingEpisodesReader(client),
      new ManualClock(at(hhmm)),
      policy,
    );
  const rowOf = (id: string) => client.patientEpisode.findUnique({ where: { patientId: id } });
  const escalationAudit = (id: string) =>
    client.auditEntry.findMany({ where: { kind: 'CATEGORY_ESCALATED', patientId: id } });

  async function triaged(id: string, hhmm: string, category: 3 | 4 | 5): Promise<void> {
    await engine.processRecord(rec.llegada(id, hhmm));
    await engine.processRecord(rec.triage(id, hhmm, category));
  }

  beforeAll(async () => {
    let url: string;
    ({ schema, url } = await createMigratedSchema(baseUrl()));
    client = newClient(url);
    engine = new ProcessEmergencyEventUseCase(
      new PrismaUnitOfWork(client),
      new ManualClock(at('06:00')),
    );
  });

  afterAll(async () => {
    await client?.$disconnect();
    if (schema !== undefined) {
      await dropTestSchema(baseUrl(), schema);
    }
  });

  it('persiste la evidencia completa y la cola refleja la categoría efectiva', async () => {
    await triaged('PAC-T01', '07:00', 4); // 11:05 → 245 > 180
    await triaged('PAC-T02', '09:05', 4); // 11:05 → 120: no escala
    await triaged('PAC-T03', '07:05', 5); // 11:05 → 240 ≤ 360: no escala

    const summary = await evaluator(new PrismaUnitOfWork(client), '11:05').execute();

    expect(summary.escalated.map((e) => e.patientId)).toEqual(['PAC-T01']);
    expect(await rowOf('PAC-T01')).toMatchObject({
      status: 'WAITING_CARE',
      originalCategory: 4,
      escalationFromCategory: 4,
      escalationToCategory: 3,
      escalatedAt: new Date(Date.UTC(2030, 0, 15, 11, 5)),
      escalationWaitingMinutes: 245,
      escalationThresholdMinutes: 180,
      escalationRule: 'ESPERA_MAYOR_AL_DOBLE_DEL_OBJETIVO',
      escalationReason: 'escalada de C4 a C3: espera 245 min > 2 x 90 min',
      version: 3,
    });
    const restored = await new PrismaPatientEpisodeRepository(client).findByPatientId(
      patientId('PAC-T01'),
    );
    expect(restored?.escalation).toEqual(summary.escalated[0]?.record);
    expect(await escalationAudit('PAC-T01')).toEqual([
      expect.objectContaining({
        at: new Date(Date.UTC(2030, 0, 15, 11, 5)),
        reason: 'escalada de C4 a C3: espera 245 min > 2 x 90 min',
        details: {
          rule: 'ESPERA_MAYOR_AL_DOBLE_DEL_OBJETIVO',
          fromCategory: 'C4',
          toCategory: 'C3',
          waitingMinutes: 245,
          thresholdMinutes: 180,
        },
      }),
    ]);

    const queue = await new GetWaitingQueueUseCase(
      new PrismaWaitingEpisodesReader(client),
      new ManualClock(at('11:05')),
      targets,
    ).execute();
    expect(queue.entries.map(toExternalQueueItem)).toEqual([
      { paciente_id: 'PAC-T01', categoria_efectiva: 3, escalada: true },
      { paciente_id: 'PAC-T02', categoria_efectiva: 4, escalada: false },
      { paciente_id: 'PAC-T03', categoria_efectiva: 5, escalada: false },
    ]);
  });

  it('evaluaciones repetidas no duplican escalamientos ni auditoría', async () => {
    const uow = new PrismaUnitOfWork(client);
    const before = await rowOf('PAC-T01');

    expect((await evaluator(uow, '11:05').execute()).escalated).toEqual([]);
    expect((await evaluator(uow, '11:30').execute()).escalated).toEqual([]);

    expect(await rowOf('PAC-T01')).toEqual(before);
    expect(await escalationAudit('PAC-T01')).toHaveLength(1);
  });

  it('si la auditoría falla, revierte el escalamiento (todo o nada) y se puede reintentar', async () => {
    await triaged('PAC-T04', '09:00', 3); // 10:31 → 91 > 90
    const before = await rowOf('PAC-T04');
    const failing = uowWith(client, {
      audit: () => ({ append: () => Promise.reject(new Error('auditoría no disponible')) }),
    });

    await expect(evaluator(failing, '10:31').execute()).rejects.toThrow('auditoría no disponible');
    expect(await rowOf('PAC-T04')).toEqual(before);
    expect(await escalationAudit('PAC-T04')).toEqual([]);

    const retry = await evaluator(new PrismaUnitOfWork(client), '10:31').execute();
    expect(retry.escalated.map((e) => e.patientId)).toEqual(['PAC-T04']);
    expect(await escalationAudit('PAC-T04')).toHaveLength(1);
  });

  it('dos evaluadores concurrentes: uno confirma, el otro detecta el conflicto sin duplicar', async () => {
    await triaged('PAC-T05', '06:00', 5); // 12:01 → 361 > 360
    let arrivals = 0;
    let releaseReads!: () => void;
    const bothRead = new Promise<void>((resolve) => (releaseReads = resolve));
    const barrier = (inner: PatientEpisodeRepository): PatientEpisodeRepository => ({
      findByPatientId: async (id) => {
        const episode = await inner.findByPatientId(id);
        if (id === 'PAC-T05' && ++arrivals === 2) {
          releaseReads();
        }
        if (id === 'PAC-T05') {
          await bothRead;
        }
        return episode;
      },
      save: (episode) => inner.save(episode),
    });
    // Solo PAC-T05 es candidato nuevo a las 12:01 (PAC-T02 llega a 176 y PAC-T03 a 296).
    const racing = uowWith(client, { episodes: barrier });

    const results = await Promise.allSettled([
      evaluator(racing, '12:01').execute(),
      evaluator(racing, '12:01').execute(),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
      ConcurrentEpisodeModificationError,
    );
    expect(await rowOf('PAC-T05')).toMatchObject({
      escalationFromCategory: 5,
      escalationToCategory: 4,
      escalationWaitingMinutes: 361,
      version: 3,
    });
    expect(await escalationAudit('PAC-T05')).toHaveLength(1);

    // Reintentar tras el conflicto es seguro: ya no hay nada que escalar.
    expect((await evaluator(new PrismaUnitOfWork(client), '12:01').execute()).escalated).toEqual(
      [],
    );
  });

  it('Q26: rechaza y persiste un inicio de atención anterior al escalamiento sin tocar el episodio', async () => {
    const before = await rowOf('PAC-T01'); // escalado a las 11:05
    const late = rec.inicioAtencion('PAC-T01', '11:04');

    expect(await engine.processRecord(late)).toMatchObject({
      outcome: 'REJECTED_STATE',
      code: 'TEMPORAL_REGRESSION',
    });

    expect(await rowOf('PAC-T01')).toEqual(before);
    expect(
      await client.processedEvent.findUnique({ where: { eventId: late.event_id } }),
    ).toMatchObject({ outcome: 'REJECTED', rejectionCode: 'TEMPORAL_REGRESSION' });
    expect(
      await client.auditEntry.findMany({
        where: { kind: 'EVENT_REJECTED', eventId: late.event_id },
      }),
    ).toHaveLength(1);
    // Reenviar el mismo evento es un duplicado sin efectos (Q16).
    expect(await engine.processRecord(late)).toMatchObject({ outcome: 'DUPLICATE' });
    expect(await rowOf('PAC-T01')).toEqual(before);
  });

  it('Q26: acepta un inicio de atención en el mismo minuto del escalamiento', async () => {
    expect(await engine.processRecord(rec.inicioAtencion('PAC-T01', '11:05'))).toMatchObject({
      outcome: 'ACCEPTED',
    });
    expect(await rowOf('PAC-T01')).toMatchObject({
      status: 'IN_CARE',
      escalatedAt: new Date(Date.UTC(2030, 0, 15, 11, 5)),
      escalationToCategory: 3,
    });
  });

  it('Q26: una fila con atención anterior al escalamiento no se restaura', async () => {
    await client.patientEpisode.update({
      where: { patientId: 'PAC-T01' },
      data: { careStartedAt: new Date(Date.UTC(2030, 0, 15, 11, 0)) },
    });
    await expect(
      new PrismaPatientEpisodeRepository(client).findByPatientId(patientId('PAC-T01')),
    ).rejects.toThrow(PersistedEpisodeError);
    // Se restituye la fila para no afectar a las pruebas siguientes del mismo esquema.
    await client.patientEpisode.update({
      where: { patientId: 'PAC-T01' },
      data: { careStartedAt: new Date(Date.UTC(2030, 0, 15, 11, 5)) },
    });
    expect(
      await new PrismaPatientEpisodeRepository(client).findByPatientId(patientId('PAC-T01')),
    ).not.toBeNull();
  });

  it('no escala a quien ya inició atención, aunque haya superado el umbral', async () => {
    await triaged('PAC-T06', '06:00', 4);
    await engine.processRecord(rec.inicioAtencion('PAC-T06', '10:00'));

    await evaluator(new PrismaUnitOfWork(client), '12:30').execute();

    expect(await rowOf('PAC-T06')).toMatchObject({ status: 'IN_CARE', escalatedAt: null });
    expect(await escalationAudit('PAC-T06')).toEqual([]);
  });
});
