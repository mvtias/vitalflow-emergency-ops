import type { EmergencyEventRecord, TriageCategoryValue } from '@vitalflow/shared';
import { toEmergencyEvent, type EmergencyEvent } from '../events/emergency-event';

/**
 * Constructores de eventos **sintéticos** para pruebas (no provienen de `data/official`).
 * Fecha ficticia 2030-01-15 e identificadores `EV-T###` / `PAC-T##`.
 */
export const SYNTHETIC_DAY = '2030-01-15';

let sequence = 0;

function nextEventId(): string {
  sequence += 1;
  return `EV-T${String(sequence).padStart(3, '0')}`;
}

export function at(hhmm: string): string {
  return `${SYNTHETIC_DAY}T${hhmm}`;
}

export const syntheticRecord = {
  llegada: (patient: string, hhmm: string): EmergencyEventRecord => ({
    event_id: nextEventId(),
    paciente_id: patient,
    tipo: 'llegada',
    fecha_hora: at(hhmm),
  }),
  triage: (
    patient: string,
    hhmm: string,
    categoria: TriageCategoryValue,
  ): EmergencyEventRecord => ({
    event_id: nextEventId(),
    paciente_id: patient,
    tipo: 'triage',
    fecha_hora: at(hhmm),
    categoria,
  }),
  inicioAtencion: (patient: string, hhmm: string, box = 'BOX-9'): EmergencyEventRecord => ({
    event_id: nextEventId(),
    paciente_id: patient,
    tipo: 'inicio_atencion',
    fecha_hora: at(hhmm),
    box,
  }),
  alta: (patient: string, hhmm: string): EmergencyEventRecord => ({
    event_id: nextEventId(),
    paciente_id: patient,
    tipo: 'alta',
    fecha_hora: at(hhmm),
  }),
  hospitalizacion: (patient: string, hhmm: string): EmergencyEventRecord => ({
    event_id: nextEventId(),
    paciente_id: patient,
    tipo: 'hospitalizacion',
    fecha_hora: at(hhmm),
  }),
};

export const syntheticEvent = {
  llegada: (patient: string, hhmm: string): EmergencyEvent =>
    toEmergencyEvent(syntheticRecord.llegada(patient, hhmm)),
  triage: (patient: string, hhmm: string, categoria: TriageCategoryValue): EmergencyEvent =>
    toEmergencyEvent(syntheticRecord.triage(patient, hhmm, categoria)),
  inicioAtencion: (patient: string, hhmm: string, box?: string): EmergencyEvent =>
    toEmergencyEvent(syntheticRecord.inicioAtencion(patient, hhmm, box)),
  alta: (patient: string, hhmm: string): EmergencyEvent =>
    toEmergencyEvent(syntheticRecord.alta(patient, hhmm)),
  hospitalizacion: (patient: string, hhmm: string): EmergencyEvent =>
    toEmergencyEvent(syntheticRecord.hospitalizacion(patient, hhmm)),
};
