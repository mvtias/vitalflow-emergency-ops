import type { PatientEpisode as PatientEpisodeRow } from '@prisma/client';
import { DomainError } from '../../../domain/errors';
import {
  ESCALATION_RULE_WAIT_OVER_TWICE_TARGET,
  type EscalationRecord,
} from '../../../domain/patient/escalation-record';
import {
  PatientEpisode,
  type PatientEpisodeSnapshot,
} from '../../../domain/patient/patient-episode';
import { boxId, patientId } from '../../../domain/value-objects/identifiers';
import { TriageCategory } from '../../../domain/value-objects/triage-category';
import {
  clinicalTimeToDate,
  dateToClinicalTime,
  optionalClinicalTime,
  optionalDate,
  PersistedRecordError,
} from './clinical-time.mapping';

/** Columnas de negocio del episodio; `version` la gestiona el repositorio. */
export type PatientEpisodeData = Omit<PatientEpisodeRow, 'version'>;

export class PersistedEpisodeError extends PersistedRecordError {
  constructor(patient: string, message: string) {
    super(`Episodio persistido inválido para ${patient}: ${message}`);
  }
}

/** Instantánea del dominio → columnas. Conserva todos los campos, incluida la evidencia de escalamiento. */
export function toEpisodeData(snapshot: PatientEpisodeSnapshot): PatientEpisodeData {
  const { escalation } = snapshot;
  return {
    patientId: snapshot.patientId,
    status: snapshot.status,
    arrivedAt: clinicalTimeToDate(snapshot.arrivedAt),
    triagedAt: optionalDate(snapshot.triagedAt),
    originalCategory: snapshot.originalCategory?.value ?? null,
    escalationFromCategory: escalation?.fromCategory.value ?? null,
    escalationToCategory: escalation?.toCategory.value ?? null,
    escalatedAt: escalation === null ? null : clinicalTimeToDate(escalation.escalatedAt),
    escalationWaitingMinutes: escalation?.waitingMinutes ?? null,
    escalationThresholdMinutes: escalation?.thresholdMinutes ?? null,
    escalationRule: escalation?.rule ?? null,
    escalationReason: escalation?.reason ?? null,
    careStartedAt: optionalDate(snapshot.careStartedAt),
    careBox: snapshot.careBox,
    closedAt: optionalDate(snapshot.closedAt),
  };
}

/**
 * Columnas → agregado, mediante `PatientEpisode.restore` (que valida las invariantes del dominio).
 * Una fila que el dominio no acepta es un error de infraestructura, no un rechazo de evento.
 */
export function fromEpisodeRow(row: PatientEpisodeData): PatientEpisode {
  try {
    return PatientEpisode.restore({
      patientId: patientId(row.patientId),
      status: row.status,
      arrivedAt: dateToClinicalTime(row.arrivedAt),
      triagedAt: optionalClinicalTime(row.triagedAt),
      originalCategory:
        row.originalCategory === null ? null : TriageCategory.of(row.originalCategory),
      escalation: escalationOf(row),
      careStartedAt: optionalClinicalTime(row.careStartedAt),
      careBox: row.careBox === null ? null : boxId(row.careBox),
      closedAt: optionalClinicalTime(row.closedAt),
    });
  } catch (error) {
    if (error instanceof DomainError || error instanceof PersistedRecordError) {
      throw new PersistedEpisodeError(row.patientId, error.message);
    }
    throw error;
  }
}

function escalationOf(row: PatientEpisodeData): EscalationRecord | null {
  const {
    escalationFromCategory: from,
    escalationToCategory: to,
    escalatedAt,
    escalationWaitingMinutes: waiting,
    escalationThresholdMinutes: threshold,
    escalationRule: rule,
    escalationReason: reason,
  } = row;
  const fields = [from, to, escalatedAt, waiting, threshold, rule, reason];
  if (fields.every((field) => field === null)) {
    return null;
  }
  if (
    from === null ||
    to === null ||
    escalatedAt === null ||
    waiting === null ||
    threshold === null ||
    reason === null ||
    rule !== ESCALATION_RULE_WAIT_OVER_TWICE_TARGET
  ) {
    throw new PersistedRecordError('evidencia de escalamiento incompleta o con regla desconocida.');
  }
  return {
    fromCategory: TriageCategory.of(from),
    toCategory: TriageCategory.of(to),
    escalatedAt: dateToClinicalTime(escalatedAt),
    waitingMinutes: waiting,
    thresholdMinutes: threshold,
    rule,
    reason,
  };
}
