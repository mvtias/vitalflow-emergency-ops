import type { PatientId } from '../../domain/value-objects/identifiers';
import type { AuditEntryKind } from '../ports/audit-log.port';
import type { AuditTrailReader, RecordedAuditEntry } from '../ports/audit-trail.reader.port';

/** Línea de la línea de tiempo de decisiones. */
export interface DecisionLine {
  readonly sequence: number;
  readonly kind: AuditEntryKind;
  readonly at: string;
  readonly eventId: string | null;
  readonly reason: string;
}

/** Por qué se escaló un paciente: la evidencia registrada al decidir (VF-007). */
export interface EscalationExplanation {
  readonly patientId: string;
  readonly at: string;
  readonly fromCategory: string;
  readonly toCategory: string;
  readonly waitingMinutes: number;
  readonly thresholdMinutes: number;
  readonly rule: string;
  readonly reason: string;
}

/** Alerta de saturación en cuyo conteo participó el paciente (VF-008). */
export interface AlertParticipation {
  readonly at: string;
  readonly waitingCount: number;
  readonly reason: string;
}

export interface PatientExplanation {
  readonly patientId: string;
  /** Todas las decisiones registradas sobre el paciente, en orden de registro. */
  readonly timeline: readonly DecisionLine[];
  readonly escalation: EscalationExplanation | null;
  readonly rejections: readonly DecisionLine[];
  readonly alertsCountedIn: readonly AlertParticipation[];
}

/** La bitácora tiene una entrada sin la evidencia que su tipo exige. */
export class IncompleteAuditEvidenceError extends Error {
  constructor(entry: RecordedAuditEntry, field: string) {
    super(
      `La entrada de auditoría #${String(entry.sequence)} (${entry.kind}) no tiene "${field}" válido.`,
    );
    this.name = 'IncompleteAuditEvidenceError';
  }
}

/**
 * Consultas explicables sobre la bitácora de decisiones (VF-012). No recalculan reglas: devuelven
 * la evidencia que el sistema registró al decidir, en el orden en que decidió. Una entrada sin la
 * evidencia de su tipo es un error explícito (no se completa ni se adivina).
 */
export class AuditTrailQueries {
  constructor(private readonly reader: AuditTrailReader) {}

  async explainPatient(patient: PatientId): Promise<PatientExplanation> {
    const entries = await this.reader.find({ patientId: patient });
    const escalations = entries.filter((e) => e.kind === 'CATEGORY_ESCALATED');
    const alerts = await this.reader.find({ kinds: ['SATURATION_ALERT'] });
    return {
      patientId: patient,
      timeline: entries.map(toLine),
      // Un episodio escala a lo sumo una vez (R4); si hubiera más, prevalece la primera decisión.
      escalation: escalations[0] === undefined ? null : toEscalation(escalations[0]),
      rejections: entries
        .filter((e) => e.kind === 'EVENT_REJECTED' || e.kind === 'EVENT_ID_CONFLICT')
        .map(toLine),
      alertsCountedIn: alerts
        .filter((alert) => text(alert, 'patientIds').split(',').includes(patient))
        .map((alert) => ({
          at: alert.at.toString(),
          waitingCount: integer(alert, 'waitingCount'),
          reason: alert.reason,
        })),
    };
  }

  /** Todos los escalamientos registrados, con su evidencia, en orden de decisión. */
  async escalations(): Promise<readonly EscalationExplanation[]> {
    const entries = await this.reader.find({ kinds: ['CATEGORY_ESCALATED'] });
    return entries.map(toEscalation);
  }
}

function toLine(entry: RecordedAuditEntry): DecisionLine {
  return {
    sequence: entry.sequence,
    kind: entry.kind,
    at: entry.at.toString(),
    eventId: entry.eventId,
    reason: entry.reason,
  };
}

function toEscalation(entry: RecordedAuditEntry): EscalationExplanation {
  if (entry.patientId === null) {
    throw new IncompleteAuditEvidenceError(entry, 'patientId');
  }
  return {
    patientId: entry.patientId,
    at: entry.at.toString(),
    fromCategory: text(entry, 'fromCategory'),
    toCategory: text(entry, 'toCategory'),
    waitingMinutes: integer(entry, 'waitingMinutes'),
    thresholdMinutes: integer(entry, 'thresholdMinutes'),
    rule: text(entry, 'rule'),
    reason: entry.reason,
  };
}

function text(entry: RecordedAuditEntry, key: string): string {
  const value = entry.details[key];
  if (typeof value !== 'string' || value === '') {
    throw new IncompleteAuditEvidenceError(entry, key);
  }
  return value;
}

function integer(entry: RecordedAuditEntry, key: string): number {
  const value = entry.details[key];
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new IncompleteAuditEvidenceError(entry, key);
  }
  return value;
}
