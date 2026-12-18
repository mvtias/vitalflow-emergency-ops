import { Prisma, type PrismaClient } from '@prisma/client';
import type { TransactionalPorts, UnitOfWork } from '../../../application/ports/unit-of-work.port';
import { PrismaAuditLog } from './prisma-audit.log';
import { PrismaBedAssignmentStore } from './prisma-bed-assignment.store';
import { PrismaPatientEpisodeRepository } from './prisma-patient-episode.repository';
import { PrismaProcessedEventStore } from './prisma-processed-event.store';
import { PrismaSaturationAlertStore } from './prisma-saturation-alert.store';
import { PrismaWaitingEpisodesReader } from './prisma-waiting-episodes.reader';

export interface PrismaUnitOfWorkOptions {
  /** Tiempo máximo de la transacción interactiva (ms). Por defecto, el de Prisma (5000). */
  readonly timeoutMs?: number;
  /** Espera máxima para obtener una conexión del pool (ms). Por defecto, el de Prisma (2000). */
  readonly maxWaitMs?: number;
}

/**
 * Unidad de trabajo sobre PostgreSQL (VF-005).
 *
 * Registro del evento procesado, episodio y auditoría usan el **mismo** cliente transaccional de
 * una transacción interactiva: se confirman juntos o, ante cualquier excepción, se revierten juntos.
 * Aislamiento `READ COMMITTED`; las actualizaciones perdidas se evitan con la versión optimista del
 * episodio y la unicidad de `event_id` con la clave primaria. No reintenta por sí misma: los
 * reintentos ante fallas transitorias los agrega `RetryingUnitOfWork` con
 * `isTransientPersistenceFailure` (VF-011, Q32).
 */
export class PrismaUnitOfWork implements UnitOfWork {
  constructor(
    private readonly client: PrismaClient,
    private readonly options: PrismaUnitOfWorkOptions = {},
  ) {}

  run<T>(work: (ports: TransactionalPorts) => Promise<T>): Promise<T> {
    return this.client.$transaction(
      (tx) =>
        work({
          processedEvents: new PrismaProcessedEventStore(tx),
          episodes: new PrismaPatientEpisodeRepository(tx),
          audit: new PrismaAuditLog(tx),
          waitingEpisodes: new PrismaWaitingEpisodesReader(tx),
          saturationAlerts: new PrismaSaturationAlertStore(tx),
          bedAssignments: new PrismaBedAssignmentStore(tx),
        }),
      {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        ...(this.options.timeoutMs === undefined ? {} : { timeout: this.options.timeoutMs }),
        ...(this.options.maxWaitMs === undefined ? {} : { maxWait: this.options.maxWaitMs }),
      },
    );
  }
}
