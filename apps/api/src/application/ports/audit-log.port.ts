import type { ClinicalTime } from '../../domain/value-objects/clinical-time';
import type { EventId, PatientId } from '../../domain/value-objects/identifiers';

/**
 * Bitácora de decisiones explicables (VF-012). Cada entrada dice qué pasó y por qué,
 * a partir de reglas y evidencia del sistema (sin modelos generativos).
 */
export const AUDIT_ENTRY_KINDS = [
  'EVENT_ACCEPTED',
  'EVENT_DUPLICATE_IGNORED',
  'EVENT_REJECTED',
  'EVENT_ID_CONFLICT',
  'STATE_CHANGED',
  'CATEGORY_ESCALATED',
  'SATURATION_ALERT',
  'OPERATIONAL_EVALUATION_SKIPPED',
  'BED_ASSIGNMENT_ATTEMPTED',
  'BED_ASSIGNMENT_SUCCEEDED',
  'BED_ASSIGNMENT_PENDING',
] as const;

export type AuditEntryKind = (typeof AUDIT_ENTRY_KINDS)[number];

export interface AuditEntry {
  readonly kind: AuditEntryKind;
  readonly at: ClinicalTime;
  readonly patientId: PatientId | null;
  readonly eventId: EventId | null;
  /** Explicación funcional en español. Sin payloads completos ni datos personales. */
  readonly reason: string;
  readonly details: Readonly<Record<string, string | number | boolean | null>>;
}

export interface AuditLog {
  append(entry: AuditEntry): Promise<void>;
}
