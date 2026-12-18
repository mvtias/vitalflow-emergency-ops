import type { Prisma, SaturationAlert as SaturationAlertRow } from '@prisma/client';
import type { SaturationAlertStore } from '../../../application/ports/saturation-alert.store.port';
import type { SaturationAlert } from '../../../domain/alerts/saturation-policy';
import { DomainError } from '../../../domain/errors';
import { patientId, type PatientId } from '../../../domain/value-objects/identifiers';
import { TriageCategory } from '../../../domain/value-objects/triage-category';
import {
  PersistedRecordError,
  clinicalTimeToDate,
  dateToClinicalTime,
} from './clinical-time.mapping';

/**
 * Clave del bloqueo consultivo de transacción que serializa las evaluaciones de saturación.
 * Valor fijo propio de VitalFlow (sin significado fuera de esta base).
 */
export const SATURATION_EVALUATION_LOCK_KEY = 80_008;

export class PersistedSaturationAlertError extends PersistedRecordError {
  constructor(sequence: bigint, message: string) {
    super(`Alerta de saturación persistida inválida (#${sequence.toString()}): ${message}`);
  }
}

/**
 * Adaptador PostgreSQL de `SaturationAlertStore` (VF-008). Solo inserta.
 *
 * `latest()` toma primero `pg_advisory_xact_lock`: dentro de `PrismaUnitOfWork` cada evaluación de
 * saturación espera a que la anterior confirme o revierta, de modo que dos transacciones no emiten
 * alertas dentro del mismo enfriamiento. El bloqueo se libera al terminar la transacción. La
 * unicidad de `at` es una defensa adicional. `lockEvaluation()` permite tomarlo antes, desde el
 * inicio del evento (VF-011, Q33); PostgreSQL apila el bloqueo dentro de la misma transacción.
 */
export class PrismaSaturationAlertStore implements SaturationAlertStore {
  constructor(private readonly db: Prisma.TransactionClient) {}

  async lockEvaluation(): Promise<void> {
    await this.db
      .$executeRaw`SELECT pg_advisory_xact_lock(${SATURATION_EVALUATION_LOCK_KEY}::bigint)`;
  }

  async latest(): Promise<SaturationAlert | null> {
    await this.lockEvaluation();
    const row = await this.db.saturationAlert.findFirst({ orderBy: { at: 'desc' } });
    return row === null ? null : fromSaturationAlertRow(row);
  }

  async append(alert: SaturationAlert): Promise<void> {
    await this.db.saturationAlert.create({
      data: {
        at: clinicalTimeToDate(alert.at),
        category: alert.category.value,
        waitingCount: alert.waitingCount,
        threshold: alert.threshold,
        cooldownMinutes: alert.cooldownMinutes,
        patientIds: [...alert.patientIds],
        reason: alert.reason,
      },
    });
  }

  async list(): Promise<readonly SaturationAlert[]> {
    const rows = await this.db.saturationAlert.findMany({ orderBy: { at: 'asc' } });
    return rows.map(fromSaturationAlertRow);
  }
}

/** Fila → alerta del dominio. Una fila inválida es un error de infraestructura, no de negocio. */
export function fromSaturationAlertRow(row: SaturationAlertRow): SaturationAlert {
  try {
    const ids = row.patientIds;
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) {
      throw new PersistedSaturationAlertError(
        row.sequence,
        'patient_ids no es una lista de texto.',
      );
    }
    if (ids.length !== row.waitingCount) {
      throw new PersistedSaturationAlertError(
        row.sequence,
        'patient_ids no coincide con waiting_count.',
      );
    }
    const patientIds: PatientId[] = ids.map((id) => patientId(id as string));
    return {
      at: dateToClinicalTime(row.at),
      category: TriageCategory.of(row.category),
      waitingCount: row.waitingCount,
      threshold: row.threshold,
      cooldownMinutes: row.cooldownMinutes,
      patientIds,
      reason: row.reason,
    };
  } catch (error) {
    if (error instanceof PersistedSaturationAlertError) {
      throw error;
    }
    if (error instanceof DomainError || error instanceof PersistedRecordError) {
      throw new PersistedSaturationAlertError(row.sequence, error.message);
    }
    throw error;
  }
}
