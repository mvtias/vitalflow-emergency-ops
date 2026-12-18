import type { PrismaClient } from '@prisma/client';
import type { TargetTimesConfig } from '@vitalflow/shared';
import { OperationalRules } from '../../apps/api/src/application/alerts/operational-rules';
import { EvaluateEscalationsUseCase } from '../../apps/api/src/application/escalation/evaluate-escalations.use-case';
import type { EventProcessingResult } from '../../apps/api/src/application/events/event-processing-result';
import { IngestEventStreamUseCase } from '../../apps/api/src/application/events/ingest-event-stream.use-case';
import { ProcessEmergencyEventUseCase } from '../../apps/api/src/application/events/process-emergency-event.use-case';
import type { PatientEpisodeRepository } from '../../apps/api/src/application/ports/patient-episode.repository.port';
import type { SaturationAlertStore } from '../../apps/api/src/application/ports/saturation-alert.store.port';
import type { UnitOfWork } from '../../apps/api/src/application/ports/unit-of-work.port';
import {
  RetryingUnitOfWork,
  type RetryNotice,
} from '../../apps/api/src/application/transactions/retrying-unit-of-work';
import { EscalationPolicy } from '../../apps/api/src/domain/policies/escalation-policy';
import { TargetTimePolicy } from '../../apps/api/src/domain/policies/target-time-policy';
import { syntheticRecord as rec } from '../../apps/api/src/domain/testing/synthetic-events.fixture';
import { ClinicalTime } from '../../apps/api/src/domain/value-objects/clinical-time';
import { ManualClock } from '../../apps/api/src/infrastructure/clock/manual-clock';
import { ConcurrentEpisodeModificationError } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-patient-episode.repository';
import { PrismaUnitOfWork } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-unit-of-work';
import { PrismaWaitingEpisodesReader } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-waiting-episodes.reader';
import { isTransientPersistenceFailure } from '../../apps/api/src/infrastructure/persistence/prisma/transient-failure';
import {
  createMigratedSchema,
  describeWithDatabase,
  dropTestSchema,
  newClient,
} from './test-database';

// Objetivos sintéticos: umbral de escalamiento C3 = 90, C4 = 180, C5 = 360 minutos.
const targets = TargetTimePolicy.fromConfig({
  unidad: 'minutos',
  objetivo: { C1: 0, C2: 15, C3: 45, C4: 90, C5: 180 },
} as TargetTimesConfig);
const policy = new EscalationPolicy(targets);
const rules = new OperationalRules(policy);
const at = (hhmm: string) => ClinicalTime.parse(`2030-01-15T${hhmm}`);
const clock = new ManualClock(at('23:59'));

interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}
function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}
/** Barrera para `parties` participantes. */
function barrier(parties: number): () => Promise<void> {
  let arrived = 0;
  const all = deferred();
  return () => {
    arrived += 1;
    if (arrived === parties) {
      all.resolve();
    }
    return all.promise;
  };
}

interface Hooks {
  readonly afterRead?: () => Promise<void>;
  readonly beforeSave?: () => Promise<void>;
  readonly afterSave?: () => Promise<void>;
  readonly beforeLatest?: () => Promise<void>;
  readonly afterLatest?: () => void;
  /** Sustituye el bloqueo anticipado de Q33 por nada (reproduce el orden de VF-008). */
  readonly withoutEarlyLock?: boolean;
}

/**
 * `PrismaUnitOfWork` real cuyos puertos ejecutan ganchos **solo en el primer intento**: permite
 * forzar un entrelazado concreto entre transacciones; los reintentos corren sin interferencia.
 */
function choreographed(client: PrismaClient, hooks: Hooks): UnitOfWork {
  const real = new PrismaUnitOfWork(client, { timeoutMs: 15_000 });
  let attempt = 0;
  return {
    run: (work) => {
      attempt += 1;
      const first = attempt === 1;
      return real.run((ports) => {
        const episodes: PatientEpisodeRepository = {
          findByPatientId: async (id) => {
            const episode = await ports.episodes.findByPatientId(id);
            if (first) {
              await hooks.afterRead?.();
            }
            return episode;
          },
          save: async (episode) => {
            if (first) {
              await hooks.beforeSave?.();
            }
            await ports.episodes.save(episode);
            if (first) {
              await hooks.afterSave?.();
            }
          },
        };
        const saturationAlerts: SaturationAlertStore = {
          lockEvaluation: () =>
            hooks.withoutEarlyLock === true
              ? Promise.resolve()
              : ports.saturationAlerts.lockEvaluation(),
          latest: async () => {
            if (first) {
              await hooks.beforeLatest?.();
            }
            const latest = await ports.saturationAlerts.latest();
            if (first) {
              hooks.afterLatest?.();
            }
            return latest;
          },
          append: (alert) => ports.saturationAlerts.append(alert),
          list: () => ports.saturationAlerts.list(),
        };
        return work({ ...ports, episodes, saturationAlerts });
      });
    },
  };
}

describeWithDatabase(
  'Concurrencia y consistencia transaccional sobre PostgreSQL (VF-011)',
  (baseUrl) => {
    const schemas: string[] = [];
    const clients: PrismaClient[] = [];
    let processA: PrismaClient;
    let processB: PrismaClient;
    let notices: RetryNotice[];

    /** Dos clientes independientes sobre el mismo esquema: dos procesos con su propio pool. */
    beforeEach(async () => {
      const { schema, url } = await createMigratedSchema(baseUrl());
      schemas.push(schema);
      processA = newClient(url);
      processB = newClient(url);
      clients.push(processA, processB);
      notices = [];
    });

    afterAll(async () => {
      await Promise.all(clients.map((c) => c.$disconnect()));
      for (const schema of schemas) {
        await dropTestSchema(baseUrl(), schema);
      }
    });

    const retrying = (inner: UnitOfWork) =>
      new RetryingUnitOfWork(inner, isTransientPersistenceFailure, {
        onRetry: (notice) => notices.push(notice),
      });
    const engine = (uow: UnitOfWork, withRules = false) =>
      new ProcessEmergencyEventUseCase(uow, clock, withRules ? rules : null);
    const seed = async (records: readonly unknown[]) => {
      const seeder = engine(new PrismaUnitOfWork(processA));
      for (const record of records) {
        expect((await seeder.processRecord(record)).outcome).toBe('ACCEPTED');
      }
    };
    const rowOf = (id: string) =>
      processA.patientEpisode.findUniqueOrThrow({ where: { patientId: id } });
    const auditOf = (kind: string, patientId: string) =>
      processA.auditEntry.count({ where: { kind, patientId } });
    const outcomes = (results: readonly EventProcessingResult[]) =>
      results.map((r) => r.outcome).sort();

    describe('actualización perdida entre un escalamiento y un evento del mismo episodio', () => {
      async function race(eventUow: (hooks: Hooks) => UnitOfWork) {
        await seed([rec.llegada('PAC-T01', '07:00'), rec.triage('PAC-T01', '07:00', 4)]);
        const bothRead = barrier(2);
        const escalationDone = deferred();
        const escalation = new EvaluateEscalationsUseCase(
          choreographed(processB, { afterRead: bothRead }),
          new PrismaWaitingEpisodesReader(processB),
          new ManualClock(at('10:30')), // 210 min > 180
          policy,
        )
          .execute()
          .finally(() => escalationDone.resolve());
        const start = rec.inicioAtencion('PAC-T01', '10:31', 'BOX-4');
        const event = engine(
          eventUow({ afterRead: bothRead, beforeSave: () => escalationDone.promise }),
        ).processRecord(start);
        return { start, settled: await Promise.allSettled([escalation, event]) };
      }

      it('sin reintentos, el control optimista impide sobrescribir el escalamiento (Q19)', async () => {
        const { start, settled } = await race((hooks) => choreographed(processA, hooks));

        expect(settled[0].status).toBe('fulfilled');
        expect(settled[1].status).toBe('rejected');
        expect((settled[1] as PromiseRejectedResult).reason).toBeInstanceOf(
          ConcurrentEpisodeModificationError,
        );
        expect(await rowOf('PAC-T01')).toMatchObject({
          status: 'WAITING_CARE',
          escalationToCategory: 3,
          version: 3,
        });
        expect(await processA.processedEvent.count({ where: { eventId: start.event_id } })).toBe(0);
      });

      it('con reintentos, el evento se vuelve a decidir sobre el estado confirmado y nada se pierde', async () => {
        const { start, settled } = await race((hooks) => retrying(choreographed(processA, hooks)));

        expect(settled.map((s) => s.status)).toEqual(['fulfilled', 'fulfilled']);
        expect((settled[1] as PromiseFulfilledResult<EventProcessingResult>).value.outcome).toBe(
          'ACCEPTED',
        );
        expect(notices).toHaveLength(1);
        expect(notices[0]?.error).toBeInstanceOf(ConcurrentEpisodeModificationError);
        expect(await rowOf('PAC-T01')).toMatchObject({
          status: 'IN_CARE',
          careBox: 'BOX-4',
          escalationFromCategory: 4,
          escalationToCategory: 3,
          version: 4,
        });
        // El intento revertido no deja huellas: un registro, una auditoría por efecto.
        expect(await processA.processedEvent.count({ where: { eventId: start.event_id } })).toBe(1);
        expect(await auditOf('CATEGORY_ESCALATED', 'PAC-T01')).toBe(1);
        expect(
          await processA.auditEntry.count({
            where: { kind: 'STATE_CHANGED', eventId: start.event_id },
          }),
        ).toBe(1);
      });
    });

    describe('creación concurrente del mismo episodio', () => {
      async function race(withRules: boolean, wrap: (inner: UnitOfWork) => UnitOfWork) {
        // Sin reglas no hay bloqueo de evaluación: ambos leen "sin episodio" antes de insertar.
        const bothRead = withRules ? undefined : barrier(2);
        const hooks: Hooks = bothRead === undefined ? {} : { afterRead: bothRead };
        return Promise.allSettled([
          engine(wrap(choreographed(processA, hooks)), withRules).processRecord(
            rec.llegada('PAC-T02', '08:00'),
          ),
          engine(wrap(choreographed(processB, hooks)), withRules).processRecord(
            rec.llegada('PAC-T02', '08:01'),
          ),
        ]);
      }

      it('sin reintentos, la segunda inserción falla como modificación concurrente', async () => {
        const settled = await race(false, (inner) => inner);

        const rejected = settled.filter((s) => s.status === 'rejected');
        expect(rejected).toHaveLength(1);
        expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
          ConcurrentEpisodeModificationError,
        );
      });

      it('con reintentos, la segunda llegada se rechaza por regla de negocio sobre el episodio ya creado', async () => {
        const settled = await race(false, retrying);

        expect(settled.every((s) => s.status === 'fulfilled')).toBe(true);
        const results = settled.map(
          (s) => (s as PromiseFulfilledResult<EventProcessingResult>).value,
        );
        expect(outcomes(results)).toEqual(['ACCEPTED', 'REJECTED_STATE']);
        expect(notices).toHaveLength(1);
        expect(await rowOf('PAC-T02')).toMatchObject({ status: 'AWAITING_TRIAGE', version: 1 });
        expect(await processA.processedEvent.count({ where: { patientId: 'PAC-T02' } })).toBe(2);
      });

      it('con reglas operacionales (Q33) los eventos se serializan y no hace falta reintentar', async () => {
        const settled = await race(true, retrying);

        const results = settled.map(
          (s) => (s as PromiseFulfilledResult<EventProcessingResult>).value,
        );
        expect(outcomes(results)).toEqual(['ACCEPTED', 'REJECTED_STATE']);
        expect(notices).toEqual([]);
      });
    });

    describe('interbloqueo entre un evento y la evaluación operacional de otro', () => {
      /**
       * A inicia la atención de R (bloquea la fila R) y luego pide el bloqueo de evaluación;
       * B ya tiene el bloqueo de evaluación y quiere escalar R. Sin el bloqueo anticipado de Q33 se
       * forma un ciclo que PostgreSQL rompe abortando una de las dos (40P01).
       */
      async function deadlockRace(wrap: (inner: UnitOfWork) => UnitOfWork) {
        await seed([
          rec.llegada('PAC-T03', '07:00'),
          rec.triage('PAC-T03', '07:00', 4), // 10:30 → 210 > 180: R debe escalar
          rec.llegada('PAC-T04', '10:00'),
        ]);
        const aSaved = deferred();
        const bLocked = deferred();
        const a = engine(
          wrap(
            choreographed(processA, {
              withoutEarlyLock: true,
              afterSave: async () => aSaved.resolve(),
              beforeLatest: () => bLocked.promise,
            }),
          ),
          true,
        ).processRecord(rec.inicioAtencion('PAC-T03', '10:30', 'BOX-1'));
        const b = engine(
          wrap(
            choreographed(processB, {
              withoutEarlyLock: true,
              beforeLatest: () => aSaved.promise,
              afterLatest: () => bLocked.resolve(),
            }),
          ),
          true,
        ).processRecord(rec.triage('PAC-T04', '10:30', 3));
        return Promise.allSettled([a, b]);
      }

      it('sin Q33 ni reintentos, PostgreSQL aborta una transacción y el error se clasifica como transitorio', async () => {
        const settled = await deadlockRace((inner) => inner);

        const rejected = settled.filter((s) => s.status === 'rejected');
        expect(rejected).toHaveLength(1);
        const reason: unknown = (rejected[0] as PromiseRejectedResult).reason;
        // Guarda del formato de error de Prisma usado por el clasificador.
        expect(String((reason as Error).message)).toContain('40P01');
        expect(isTransientPersistenceFailure(reason)).toBe(true);
      }, 30_000);

      it('sin Q33 pero con reintentos, la transacción abortada se repite y ambos eventos se aplican', async () => {
        const settled = await deadlockRace(retrying);

        expect(settled.map((s) => s.status)).toEqual(['fulfilled', 'fulfilled']);
        // El primer reintento es por el interbloqueo (40P01, informado como error desconocido de
        // Prisma o como P2010 según qué consulta elija PostgreSQL como víctima). Sin Q33, el
        // reintento aún puede chocar con la otra transacción por versión optimista: también es
        // transitorio y se vuelve a intentar.
        expect(notices.length).toBeGreaterThanOrEqual(1);
        expect(String((notices[0]?.error as Error).message)).toContain('40P01');
        expect(notices.every((n) => isTransientPersistenceFailure(n.error))).toBe(true);
        expect(await rowOf('PAC-T03')).toMatchObject({ status: 'IN_CARE', careBox: 'BOX-1' });
        expect(await rowOf('PAC-T04')).toMatchObject({ status: 'WAITING_CARE' });
        expect(await auditOf('CATEGORY_ESCALATED', 'PAC-T03')).toBeLessThanOrEqual(1);
      }, 30_000);

      it('con Q33, eventos concurrentes con reglas no se interbloquean ni requieren reintentos', async () => {
        await seed([rec.llegada('PAC-T03', '07:00'), rec.triage('PAC-T03', '07:00', 4)]);
        const newcomers = ['PAC-T10', 'PAC-T11', 'PAC-T12', 'PAC-T13', 'PAC-T14', 'PAC-T15'];
        await seed(newcomers.map((p) => rec.llegada(p, '10:00')));

        const results = await Promise.all([
          engine(retrying(new PrismaUnitOfWork(processA)), true).processRecord(
            rec.inicioAtencion('PAC-T03', '10:30', 'BOX-1'),
          ),
          ...newcomers.map((p, i) =>
            engine(
              retrying(new PrismaUnitOfWork(i % 2 === 0 ? processA : processB)),
              true,
            ).processRecord(rec.triage(p, '10:30', 3)),
          ),
        ]);

        expect(results.every((r) => r.outcome === 'ACCEPTED')).toBe(true);
        expect(notices).toEqual([]);
        expect(await rowOf('PAC-T03')).toMatchObject({ status: 'IN_CARE' });
        expect(await auditOf('CATEGORY_ESCALATED', 'PAC-T03')).toBeLessThanOrEqual(1);
        expect(await processA.saturationAlert.count()).toBe(1);
      }, 30_000);
    });

    it('reintentos agotados: error explícito, sin efectos parciales y el stream se detiene (Q17)', async () => {
      await seed([rec.llegada('PAC-T05', '08:00')]);
      const real = new PrismaUnitOfWork(processA);
      const alwaysConflicting: UnitOfWork = {
        run: (work) =>
          real.run((ports) =>
            work({
              ...ports,
              episodes: {
                findByPatientId: (id) => ports.episodes.findByPatientId(id),
                save: () =>
                  Promise.reject(new ConcurrentEpisodeModificationError('PAC-T05', 'contención')),
              },
            }),
          ),
      };
      const uow = new RetryingUnitOfWork(alwaysConflicting, isTransientPersistenceFailure, {
        maxAttempts: 3,
        sleep: () => Promise.resolve(),
      });
      const triage = rec.triage('PAC-T05', '08:05', 3);
      const lines = [triage, rec.llegada('PAC-T06', '08:06')].map((r) => JSON.stringify(r));

      const summary = await new IngestEventStreamUseCase(engine(uow)).execute(lines);

      expect(summary.aborted).toMatchObject({ stage: 'PROCESSING', lineNumber: 1 });
      expect(summary.aborted?.message).toContain('3 veces');
      expect(await processA.processedEvent.count({ where: { eventId: triage.event_id } })).toBe(0);
      expect(await processA.patientEpisode.count({ where: { patientId: 'PAC-T06' } })).toBe(0);
      expect(await rowOf('PAC-T05')).toMatchObject({ status: 'AWAITING_TRIAGE', version: 1 });
    });
  },
);
