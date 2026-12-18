import type { PrismaClient } from '@prisma/client';
import type { EmergencyEventRecord } from '@vitalflow/shared';
import { IngestEventStreamUseCase } from '../../apps/api/src/application/events/ingest-event-stream.use-case';
import { ProcessEmergencyEventUseCase } from '../../apps/api/src/application/events/process-emergency-event.use-case';
import type { AuditLog } from '../../apps/api/src/application/ports/audit-log.port';
import type { PatientEpisodeRepository } from '../../apps/api/src/application/ports/patient-episode.repository.port';
import type { UnitOfWork } from '../../apps/api/src/application/ports/unit-of-work.port';
import { syntheticRecord as rec } from '../../apps/api/src/domain/testing/synthetic-events.fixture';
import { ClinicalTime } from '../../apps/api/src/domain/value-objects/clinical-time';
import { ManualClock } from '../../apps/api/src/infrastructure/clock/manual-clock';
import { PrismaAuditLog } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-audit.log';
import {
  ConcurrentEpisodeModificationError,
  PrismaPatientEpisodeRepository,
} from '../../apps/api/src/infrastructure/persistence/prisma/prisma-patient-episode.repository';
import { PrismaProcessedEventStore } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-processed-event.store';
import { PrismaWaitingEpisodesReader } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-waiting-episodes.reader';
import { PrismaBedAssignmentStore } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-bed-assignment.store';
import { PrismaSaturationAlertStore } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-saturation-alert.store';
import { PrismaUnitOfWork } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-unit-of-work';
import {
  createMigratedSchema,
  describeWithDatabase,
  dropTestSchema,
  newClient,
} from './test-database';

const line = (record: EmergencyEventRecord) => JSON.stringify(record);
const CLOCK = '2030-01-15T23:00';

/** Estado de negocio persistido (sin auditoría). */
async function businessState(client: PrismaClient) {
  return {
    processed: await client.processedEvent.findMany({ orderBy: { eventId: 'asc' } }),
    episodes: await client.patientEpisode.findMany({ orderBy: { patientId: 'asc' } }),
  };
}

/**
 * Unidad de trabajo de prueba sobre una transacción **real** de PostgreSQL, con puertos
 * reemplazables para simular fallas. No hay inyección de fallas en el código de producción.
 */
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

describeWithDatabase('Motor de eventos sobre PrismaUnitOfWork (VF-005)', (baseUrl) => {
  let schema: string;
  let client: PrismaClient;
  let engine: ProcessEmergencyEventUseCase;

  const engineOn = (uow: UnitOfWork) =>
    new ProcessEmergencyEventUseCase(uow, new ManualClock(ClinicalTime.parse(CLOCK)));

  beforeAll(async () => {
    let url: string;
    ({ schema, url } = await createMigratedSchema(baseUrl()));
    client = newClient(url);
    engine = engineOn(new PrismaUnitOfWork(client));
  });

  afterAll(async () => {
    await client?.$disconnect();
    if (schema !== undefined) {
      await dropTestSchema(baseUrl(), schema);
    }
  });

  beforeEach(async () => {
    await client.$transaction([
      client.auditEntry.deleteMany(),
      client.patientEpisode.deleteMany(),
      client.processedEvent.deleteMany(),
    ]);
  });

  const episodeOf = (patient: string) =>
    client.patientEpisode.findUnique({ where: { patientId: patient } });

  describe('ciclo de vida', () => {
    it('debe persistir cada estado del ciclo completo hasta el alta', async () => {
      const steps = [
        [rec.llegada('PAC-T01', '08:00'), 'AWAITING_TRIAGE'],
        [rec.triage('PAC-T01', '08:05', 3), 'WAITING_CARE'],
        [rec.inicioAtencion('PAC-T01', '08:30', 'BOX-3'), 'IN_CARE'],
        [rec.alta('PAC-T01', '09:10'), 'DISCHARGED'],
      ] as const;

      for (const [index, [record, status]] of steps.entries()) {
        expect((await engine.processLine(line(record))).outcome).toBe('ACCEPTED');
        expect(await episodeOf('PAC-T01')).toMatchObject({ status, version: index + 1 });
      }
      expect(await episodeOf('PAC-T01')).toMatchObject({
        originalCategory: 3,
        careBox: 'BOX-3',
        closedAt: new Date('2030-01-15T09:10:00.000Z'),
      });
      expect(await client.processedEvent.count({ where: { outcome: 'ACCEPTED' } })).toBe(4);
      expect(await client.auditEntry.count({ where: { kind: 'STATE_CHANGED' } })).toBe(4);
    });

    it('debe cerrar un episodio por hospitalización', async () => {
      for (const record of [
        rec.llegada('PAC-T02', '08:00'),
        rec.triage('PAC-T02', '08:02', 1),
        rec.inicioAtencion('PAC-T02', '08:02'),
        rec.hospitalizacion('PAC-T02', '08:40'),
      ]) {
        await engine.processLine(line(record));
      }
      expect(await episodeOf('PAC-T02')).toMatchObject({ status: 'HOSPITALIZED', version: 4 });
    });
  });

  describe('rechazos sin mutación del estado persistido', () => {
    beforeEach(async () => {
      await engine.processLine(line(rec.llegada('PAC-T03', '08:00')));
      await engine.processLine(line(rec.triage('PAC-T03', '08:05', 4)));
    });

    it('debe rechazar una transición inválida y registrarla sin tocar el episodio', async () => {
      const before = await episodeOf('PAC-T03');
      const alta = rec.alta('PAC-T03', '08:20'); // alta sin inicio de atención

      const result = await engine.processLine(line(alta));

      expect(result).toMatchObject({ outcome: 'REJECTED_STATE', code: 'INVALID_TRANSITION' });
      expect(await episodeOf('PAC-T03')).toEqual(before);
      expect(
        await client.processedEvent.findUnique({ where: { eventId: alta.event_id } }),
      ).toMatchObject({ outcome: 'REJECTED', rejectionCode: 'INVALID_TRANSITION' });
      expect(await client.auditEntry.count({ where: { kind: 'EVENT_REJECTED' } })).toBe(1);
    });

    it('debe rechazar una regresión temporal sin tocar el episodio', async () => {
      const before = await episodeOf('PAC-T03');
      const result = await engine.processLine(line(rec.inicioAtencion('PAC-T03', '08:01')));
      expect(result).toMatchObject({ outcome: 'REJECTED_STATE', code: 'TEMPORAL_REGRESSION' });
      expect(await episodeOf('PAC-T03')).toEqual(before);
    });

    it('debe rechazar una segunda llegada con el episodio abierto (Q8)', async () => {
      const before = await episodeOf('PAC-T03');
      const result = await engine.processLine(line(rec.llegada('PAC-T03', '09:00')));
      expect(result).toMatchObject({ outcome: 'REJECTED_STATE', code: 'INVALID_TRANSITION' });
      expect(await episodeOf('PAC-T03')).toEqual(before);
    });

    it('debe rechazar un alta sin llegada sin crear episodio (CA4)', async () => {
      const result = await engine.processLine(line(rec.alta('PAC-T04', '08:00')));
      expect(result).toMatchObject({ outcome: 'REJECTED_STATE', code: 'INVALID_TRANSITION' });
      expect(await episodeOf('PAC-T04')).toBeNull();
    });

    it('no debe modificar un episodio cerrado', async () => {
      await engine.processLine(line(rec.inicioAtencion('PAC-T03', '08:30')));
      await engine.processLine(line(rec.alta('PAC-T03', '09:00')));
      const closed = await episodeOf('PAC-T03');

      const result = await engine.processLine(line(rec.hospitalizacion('PAC-T03', '09:30')));

      expect(result.outcome).toBe('REJECTED_STATE');
      expect(await episodeOf('PAC-T03')).toEqual(closed);
    });
  });

  describe('idempotencia', () => {
    it('debe ignorar un duplicado sin repetir efectos de negocio', async () => {
      const triage = rec.triage('PAC-T05', '08:05', 2);
      await engine.processLine(line(rec.llegada('PAC-T05', '08:00')));
      await engine.processLine(line(triage));
      const before = await businessState(client);

      expect((await engine.processLine(line(triage))).outcome).toBe('DUPLICATE');

      expect(await businessState(client)).toEqual(before);
      expect(await client.auditEntry.count({ where: { kind: 'EVENT_DUPLICATE_IGNORED' } })).toBe(1);
    });

    it('debe conservar el primer evento ante un conflicto de event_id', async () => {
      const triage = rec.triage('PAC-T06', '08:05', 4);
      await engine.processLine(line(rec.llegada('PAC-T06', '08:00')));
      await engine.processLine(line(triage));
      const before = await businessState(client);

      const result = await engine.processLine(
        line({ ...triage, categoria: 1 } as EmergencyEventRecord),
      );

      expect(result.outcome).toBe('CONFLICT');
      expect(await businessState(client)).toEqual(before);
      expect(await episodeOf('PAC-T06')).toMatchObject({ originalCategory: 4 });
    });
  });

  describe('atomicidad de la unidad de trabajo', () => {
    it('debe revertir evento y episodio si falla la auditoría', async () => {
      const failing = engineOn(
        uowWith(client, {
          audit: () => ({ append: () => Promise.reject(new Error('auditoría no disponible')) }),
        }),
      );

      await expect(failing.processLine(line(rec.llegada('PAC-T07', '08:00')))).rejects.toThrow(
        'auditoría no disponible',
      );

      expect(await businessState(client)).toEqual({ processed: [], episodes: [] });
    });

    it('debe revertir el registro del evento y la auditoría si falla el repositorio', async () => {
      await engine.processLine(line(rec.llegada('PAC-T08', '08:00')));
      const before = await businessState(client);
      const auditBefore = await client.auditEntry.count();
      const failing = engineOn(
        uowWith(client, {
          episodes: (inner) => ({
            findByPatientId: (id) => inner.findByPatientId(id),
            save: () => Promise.reject(new Error('repositorio no disponible')),
          }),
        }),
      );

      await expect(failing.processLine(line(rec.triage('PAC-T08', '08:05', 3)))).rejects.toThrow(
        'repositorio no disponible',
      );

      expect(await businessState(client)).toEqual(before);
      expect(await client.auditEntry.count()).toBe(auditBefore);
    });

    it('debe permitir reprocesar el evento después de una falla, sin cambios parciales previos', async () => {
      const stream = [
        line(rec.llegada('PAC-T09', '08:00')),
        line(rec.triage('PAC-T09', '08:05', 3)),
        line(rec.inicioAtencion('PAC-T09', '08:30')),
      ];
      let calls = 0;
      const realUow = new PrismaUnitOfWork(client);
      const flaky: UnitOfWork = {
        run: (work) =>
          ++calls === 2 ? Promise.reject(new Error('conexión perdida')) : realUow.run(work),
      };

      const first = await new IngestEventStreamUseCase(engineOn(flaky)).execute(stream);
      expect(first.aborted).toMatchObject({ stage: 'PROCESSING', lineNumber: 2 });
      expect(await client.processedEvent.count()).toBe(1);

      const retry = await new IngestEventStreamUseCase(engine).execute(stream);
      expect(retry.results.map((r) => r.result.outcome)).toEqual([
        'DUPLICATE',
        'ACCEPTED',
        'ACCEPTED',
      ]);
      expect(await episodeOf('PAC-T09')).toMatchObject({ status: 'IN_CARE', version: 3 });
    });
  });

  describe('actualizaciones concurrentes incompatibles', () => {
    it('debe detectar dos eventos que leen la misma versión y confirmar solo el primero', async () => {
      await engine.processLine(line(rec.llegada('PAC-T10', '08:00')));
      await engine.processLine(line(rec.triage('PAC-T10', '08:05', 3)));

      // Barrera: ambas transacciones leen el episodio antes de que alguna escriba.
      let arrivals = 0;
      let releaseReads!: () => void;
      const bothRead = new Promise<void>((resolve) => (releaseReads = resolve));
      const barrier = (inner: PatientEpisodeRepository): PatientEpisodeRepository => ({
        findByPatientId: async (id) => {
          const episode = await inner.findByPatientId(id);
          if (++arrivals === 2) {
            releaseReads();
          }
          await bothRead;
          return episode;
        },
        save: (episode) => inner.save(episode),
      });
      const racing = engineOn(uowWith(client, { episodes: barrier }));
      const box1 = rec.inicioAtencion('PAC-T10', '08:30', 'BOX-1');
      const box2 = rec.inicioAtencion('PAC-T10', '08:31', 'BOX-2');

      const results = await Promise.allSettled([
        racing.processLine(line(box1)),
        racing.processLine(line(box2)),
      ]);

      const accepted = results.filter((r) => r.status === 'fulfilled');
      const failed = results.filter((r) => r.status === 'rejected');
      expect(accepted).toHaveLength(1);
      expect(failed).toHaveLength(1);
      expect((failed[0] as PromiseRejectedResult).reason).toBeInstanceOf(
        ConcurrentEpisodeModificationError,
      );
      // Sin pérdida silenciosa: el episodio refleja exactamente el evento confirmado.
      const winner = results[0]?.status === 'fulfilled' ? box1 : box2;
      const loser = winner === box1 ? box2 : box1;
      expect(await episodeOf('PAC-T10')).toMatchObject({
        status: 'IN_CARE',
        careBox: winner.tipo === 'inicio_atencion' ? winner.box : null,
        version: 3,
      });
      expect(
        await client.processedEvent.findUnique({ where: { eventId: loser.event_id } }),
      ).toBeNull();

      // El evento perdedor se puede reprocesar: ahora el dominio lo rechaza con el estado real.
      expect(await engine.processLine(line(loser))).toMatchObject({
        outcome: 'REJECTED_STATE',
        code: 'INVALID_TRANSITION',
      });
    });
  });
});
