import {
  BedAssignmentStatus as BedAssignmentStatusRow,
  type BedAssignment as BedAssignmentRow,
  type Prisma,
} from '@prisma/client';
import type { BedAssignmentStore } from '../../../application/ports/bed-assignment.store.port';
import { BedAssignmentStatus } from '../../../domain/beds/bed-assignment';
import type {
  BedAssignmentFailure,
  BedAssignmentSource,
  RecordedBedAssignment,
} from '../../../domain/beds/bed-assignment-record';
import { DomainError } from '../../../domain/errors';
import { boxId, patientId, type PatientId } from '../../../domain/value-objects/identifiers';
import {
  PersistedRecordError,
  clinicalTimeToDate,
  dateToClinicalTime,
} from './clinical-time.mapping';

/**
 * El registro de asignación cambió (o se creó) en otra transacción desde que se leyó. La unidad de
 * trabajo se revierte por completo; es transitorio y `RetryingUnitOfWork` la repite (VF-011).
 */
export class ConcurrentBedAssignmentModificationError extends Error {
  constructor(patient: string, detail: string) {
    super(`Actualización concurrente del registro de asignación de box de ${patient}: ${detail}`);
    this.name = 'ConcurrentBedAssignmentModificationError';
  }
}

export class PersistedBedAssignmentError extends PersistedRecordError {
  constructor(patient: string, message: string) {
    super(`Registro de asignación de box persistido inválido (${patient}): ${message}`);
  }
}

const FAILURES: readonly BedAssignmentFailure[] = ['UNAVAILABLE', 'TIMEOUT', 'TRANSPORT_ERROR'];
const SOURCES: readonly BedAssignmentSource[] = ['CONNECTOR', 'RECONCILIATION'];

/**
 * Adaptador PostgreSQL de `BedAssignmentStore` (VF-021).
 *
 * Concurrencia optimista como el repositorio de episodios: recuerda la `version` leída por paciente
 * dentro de la transacción y actualiza con `WHERE version = leída`; la creación usa
 * `ON CONFLICT DO NOTHING`. Si otra transacción ganó, lanza `ConcurrentBedAssignmentModificationError`
 * sin sobrescribir.
 */
export class PrismaBedAssignmentStore implements BedAssignmentStore {
  private readonly versions = new Map<PatientId, number>();

  constructor(private readonly db: Prisma.TransactionClient) {}

  async findByPatientId(patient: PatientId): Promise<RecordedBedAssignment | null> {
    const row = await this.db.bedAssignment.findUnique({ where: { patientId: patient } });
    return row === null ? null : this.remember(row);
  }

  async findPending(): Promise<readonly RecordedBedAssignment[]> {
    const rows = await this.db.bedAssignment.findMany({
      where: { status: BedAssignmentStatusRow.PENDING_BOX },
      orderBy: { patientId: 'asc' },
    });
    return rows.map((row) => this.remember(row));
  }

  async save(record: RecordedBedAssignment): Promise<void> {
    const data = toBedAssignmentData(record);
    const readVersion = this.versions.get(record.patientId);

    if (readVersion === undefined) {
      const { count } = await this.db.bedAssignment.createMany({
        data: [{ ...data, version: 1 }],
        skipDuplicates: true,
      });
      if (count === 0) {
        throw new ConcurrentBedAssignmentModificationError(
          record.patientId,
          'el registro ya existe.',
        );
      }
      this.versions.set(record.patientId, 1);
      return;
    }

    const { count } = await this.db.bedAssignment.updateMany({
      where: { patientId: record.patientId, version: readVersion },
      data: { ...data, version: readVersion + 1 },
    });
    if (count === 0) {
      throw new ConcurrentBedAssignmentModificationError(
        record.patientId,
        `la versión ${String(readVersion)} ya no está vigente.`,
      );
    }
    this.versions.set(record.patientId, readVersion + 1);
  }

  private remember(row: BedAssignmentRow): RecordedBedAssignment {
    const record = fromBedAssignmentRow(row);
    this.versions.set(record.patientId, row.version);
    return record;
  }
}

function toBedAssignmentData(record: RecordedBedAssignment) {
  return {
    patientId: record.patientId,
    status: record.status,
    idempotencyKey: record.idempotencyKey,
    box: record.box,
    attempts: record.attempts,
    lastFailure: record.lastFailure,
    source: record.source,
    updatedAt: clinicalTimeToDate(record.updatedAt),
  };
}

/** Fila → registro del dominio. Una fila inválida es un error de infraestructura. */
export function fromBedAssignmentRow(row: BedAssignmentRow): RecordedBedAssignment {
  try {
    const source = SOURCES.find((s) => s === row.source);
    if (source === undefined) {
      throw new PersistedBedAssignmentError(row.patientId, `source desconocido "${row.source}".`);
    }
    const base = {
      patientId: patientId(row.patientId),
      idempotencyKey: row.idempotencyKey,
      attempts: row.attempts,
      source,
      updatedAt: dateToClinicalTime(row.updatedAt),
    };
    if (row.status === BedAssignmentStatusRow.ASSIGNED) {
      if (row.box === null || row.lastFailure !== null) {
        throw new PersistedBedAssignmentError(row.patientId, 'asignado sin box o con falla.');
      }
      return {
        ...base,
        status: BedAssignmentStatus.ASSIGNED,
        box: boxId(row.box),
        lastFailure: null,
      };
    }
    const lastFailure = FAILURES.find((f) => f === row.lastFailure);
    if (row.box !== null || lastFailure === undefined) {
      throw new PersistedBedAssignmentError(
        row.patientId,
        'pendiente con box o sin causa de falla.',
      );
    }
    return { ...base, status: BedAssignmentStatus.PENDING_BOX, box: null, lastFailure };
  } catch (error) {
    if (error instanceof PersistedBedAssignmentError) {
      throw error;
    }
    if (error instanceof DomainError || error instanceof PersistedRecordError) {
      throw new PersistedBedAssignmentError(row.patientId, error.message);
    }
    throw error;
  }
}
