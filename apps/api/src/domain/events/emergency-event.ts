import type { EmergencyEventRecord } from '@vitalflow/shared';
import { ClinicalTime } from '../value-objects/clinical-time';
import {
  boxId,
  eventId,
  patientId,
  type BoxId,
  type EventId,
  type PatientId,
} from '../value-objects/identifiers';
import { TriageCategory } from '../value-objects/triage-category';

/**
 * Evento de urgencia en términos de dominio: mismos hechos que el contrato oficial,
 * expresados con value objects ya validados.
 */
interface EmergencyEventBase {
  readonly eventId: EventId;
  readonly patientId: PatientId;
  readonly occurredAt: ClinicalTime;
}

export type EmergencyEvent =
  | (EmergencyEventBase & { readonly type: 'llegada' })
  | (EmergencyEventBase & { readonly type: 'triage'; readonly category: TriageCategory })
  | (EmergencyEventBase & { readonly type: 'inicio_atencion'; readonly box: BoxId })
  | (EmergencyEventBase & { readonly type: 'alta' })
  | (EmergencyEventBase & { readonly type: 'hospitalizacion' });

/** Traduce un registro del contrato oficial (ya validado estructuralmente) a evento de dominio. */
export function toEmergencyEvent(record: EmergencyEventRecord): EmergencyEvent {
  const base: EmergencyEventBase = {
    eventId: eventId(record.event_id),
    patientId: patientId(record.paciente_id),
    occurredAt: ClinicalTime.parse(record.fecha_hora),
  };
  switch (record.tipo) {
    case 'triage':
      return { ...base, type: 'triage', category: TriageCategory.of(record.categoria) };
    case 'inicio_atencion':
      return { ...base, type: 'inicio_atencion', box: boxId(record.box) };
    default:
      return { ...base, type: record.tipo };
  }
}
