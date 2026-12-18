import type { ProcessedEvent } from '@prisma/client';
import type { ProcessedEventEntry } from '../../../application/ports/processed-event-store.port';
import { isDomainErrorCode } from '../../../domain/errors';
import { eventId, patientId } from '../../../domain/value-objects/identifiers';
import {
  clinicalTimeToDate,
  dateToClinicalTime,
  PersistedRecordError,
} from './clinical-time.mapping';

export function toProcessedEventRow(entry: ProcessedEventEntry): ProcessedEvent {
  return {
    eventId: entry.eventId,
    patientId: entry.patientId,
    occurredAt: clinicalTimeToDate(entry.occurredAt),
    fingerprint: entry.fingerprint,
    outcome: entry.outcome,
    rejectionCode: entry.rejectionCode,
  };
}

/**
 * Reconstruye la entrada del puerto desde una fila. Una fila incoherente indica datos corruptos o
 * escritos fuera del adaptador: se informa con un error de infraestructura, no se corrige.
 */
export function fromProcessedEventRow(row: ProcessedEvent): ProcessedEventEntry {
  const { rejectionCode, outcome } = row;
  if (rejectionCode !== null && !isDomainErrorCode(rejectionCode)) {
    throw new PersistedProcessedEventError(
      `Código de rechazo desconocido para ${row.eventId}: ${rejectionCode}.`,
    );
  }
  if ((outcome === 'REJECTED') !== (rejectionCode !== null)) {
    throw new PersistedProcessedEventError(
      `Resultado ${outcome} incoherente con el código de rechazo para ${row.eventId}.`,
    );
  }
  return {
    eventId: eventId(row.eventId),
    patientId: patientId(row.patientId),
    occurredAt: dateToClinicalTime(row.occurredAt),
    fingerprint: row.fingerprint,
    outcome,
    rejectionCode,
  };
}

export class PersistedProcessedEventError extends PersistedRecordError {
  constructor(message: string) {
    super(`Registro de evento procesado inválido: ${message}`);
  }
}
