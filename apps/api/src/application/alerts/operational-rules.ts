import {
  evaluateSaturation,
  evaluationInstantConflict,
  type SaturationAlert,
  type SaturationEvaluation,
} from '../../domain/alerts/saturation-policy';
import type { PatientEpisode } from '../../domain/patient/patient-episode';
import type { EscalationPolicy } from '../../domain/policies/escalation-policy';
import type { ClinicalTime } from '../../domain/value-objects/clinical-time';
import type { EventId } from '../../domain/value-objects/identifiers';
import {
  escalationAuditEntry,
  type AppliedEscalation,
} from '../escalation/evaluate-escalations.use-case';
import type { AuditEntry } from '../ports/audit-log.port';
import type { TransactionalPorts } from '../ports/unit-of-work.port';

export type OperationalRulesOutcome =
  | {
      readonly kind: 'EVALUATED';
      readonly at: ClinicalTime;
      readonly escalated: readonly AppliedEscalation[];
      readonly saturation: SaturationEvaluation;
    }
  | { readonly kind: 'SKIPPED'; readonly at: ClinicalTime; readonly reason: string };

/**
 * Reglas operacionales evaluadas tras cada evento **aceptado** (VF-008, Q3/Q28/Q29), dentro de la
 * misma unidad de trabajo del evento, en la hora del evento:
 *
 * 1. Aplica los escalamientos vigentes en ese instante (`EscalationPolicy`, VF-007): cada episodio
 *    se relee por el repositorio, se re-evalúa, se registra, se guarda y se audita.
 * 2. Evalúa la saturación sobre los pacientes en espera con su categoría efectiva resultante y, si
 *    corresponde, persiste la alerta y la audita (`SATURATION_ALERT`).
 *
 * Si la hora del evento es anterior a la última alerta, a un triage en espera o a un escalamiento
 * registrado (evento tardío en ingestión en vivo), no se evalúa en el pasado: se audita la omisión
 * y el evento se confirma igual (Q31). El siguiente evento en orden evalúa con el estado completo.
 *
 * Orden de bloqueos (VF-011, Q33): el motor llama a `serialize` antes de leer y escribir el episodio
 * del evento. Así toda transacción con reglas toma primero el bloqueo de evaluación y después las
 * filas de episodios, y un evento no puede quedar esperando la evaluación mientras otra transacción
 * espera la fila que ese evento ya bloqueó (interbloqueo).
 */
export class OperationalRules {
  constructor(private readonly escalationPolicy: EscalationPolicy) {}

  /** Toma el bloqueo de evaluación operacional de la transacción (Q33). */
  serialize(ports: TransactionalPorts): Promise<void> {
    return ports.saturationAlerts.lockEvaluation();
  }

  async applyAt(
    ports: TransactionalPorts,
    at: ClinicalTime,
    triggerEventId: EventId,
  ): Promise<OperationalRulesOutcome> {
    // Primero la última alerta: el adaptador serializa aquí las evaluaciones concurrentes.
    const lastAlert = await ports.saturationAlerts.latest();
    const waiting = await ports.waitingEpisodes.findWaiting();
    const conflict = evaluationInstantConflict(waiting, at, lastAlert?.at ?? null);
    if (conflict !== null) {
      await ports.audit.append(skippedEntry(at, triggerEventId, conflict));
      return { kind: 'SKIPPED', at, reason: conflict };
    }

    const escalated: AppliedEscalation[] = [];
    const current: PatientEpisode[] = [];
    for (const candidate of waiting) {
      const applied =
        this.escalationPolicy.evaluate(candidate, at) === null
          ? null
          : await this.escalate(ports, candidate, at);
      current.push(applied?.episode ?? candidate);
      if (applied !== null) {
        escalated.push(applied.escalation);
      }
    }

    const saturation = evaluateSaturation(current, at, lastAlert?.at ?? null);
    if (saturation.kind === 'ALERT') {
      await ports.saturationAlerts.append(saturation.alert);
      await ports.audit.append(alertEntry(saturation.alert, triggerEventId));
    }
    return { kind: 'EVALUATED', at, escalated, saturation };
  }

  /** Relee por el repositorio (control de versión), re-evalúa y registra el escalamiento. */
  private async escalate(
    ports: TransactionalPorts,
    candidate: PatientEpisode,
    at: ClinicalTime,
  ): Promise<{ episode: PatientEpisode; escalation: AppliedEscalation } | null> {
    const episode = await ports.episodes.findByPatientId(candidate.patientId);
    const record = episode === null ? null : this.escalationPolicy.evaluate(episode, at);
    if (episode === null || record === null) {
      return null;
    }
    episode.recordEscalation(record);
    await ports.episodes.save(episode);
    await ports.audit.append(escalationAuditEntry(episode.patientId, record));
    return { episode, escalation: { patientId: episode.patientId, record } };
  }
}

function alertEntry(alert: SaturationAlert, triggerEventId: EventId): AuditEntry {
  return {
    kind: 'SATURATION_ALERT',
    at: alert.at,
    patientId: null,
    eventId: triggerEventId,
    reason: alert.reason,
    details: {
      category: alert.category.label,
      waitingCount: alert.waitingCount,
      threshold: alert.threshold,
      cooldownMinutes: alert.cooldownMinutes,
      patientIds: alert.patientIds.join(','),
    },
  };
}

function skippedEntry(at: ClinicalTime, triggerEventId: EventId, reason: string): AuditEntry {
  return {
    kind: 'OPERATIONAL_EVALUATION_SKIPPED',
    at,
    patientId: null,
    eventId: triggerEventId,
    reason: `Reglas operacionales no evaluadas: ${reason}`,
    details: { at: at.toString() },
  };
}
