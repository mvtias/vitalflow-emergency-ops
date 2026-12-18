import type { AssignBedResult } from '../../../../application/beds/assign-bed.use-case';
import type { BedReconciliationSummary } from '../../../../application/engine/emergency-engine';
import type { EscalationEvaluationSummary } from '../../../../application/escalation/evaluate-escalations.use-case';
import type { RecordedAuditEntry } from '../../../../application/ports/audit-trail.reader.port';
import type { SaturationAlert } from '../../../../domain/alerts/saturation-policy';
import type { RecordedBedAssignment } from '../../../../domain/beds/bed-assignment-record';
import type { WaitingQueue } from '../../../../domain/queue/waiting-queue';

/**
 * Presentadores HTTP: convierten los resultados del motor en JSON estable y en español funcional.
 * Ningún tipo de dominio sale tal cual: las categorías se expresan con su etiqueta (`C1`…`C5`) y
 * las horas clínicas en `YYYY-MM-DDTHH:mm`.
 */

export function presentQueue(queue: WaitingQueue) {
  return {
    evaluatedAt: queue.evaluatedAt.toString(),
    totalWaiting: queue.entries.length,
    slaBreaches: queue.entries.filter((entry) => entry.targetExceeded).length,
    items: queue.entries.map((entry) => ({
      position: entry.position,
      patientId: entry.patientId,
      originalCategory: entry.originalCategory.label,
      effectiveCategory: entry.effectiveCategory.label,
      escalated: entry.escalated,
      waitingMinutes: entry.waitingMinutes,
      targetMinutes: entry.targetMinutes,
      targetExceeded: entry.targetExceeded,
      breachMinutes: entry.breachMinutes,
      reasons: entry.reasons,
    })),
  };
}

export function presentEscalations(summary: EscalationEvaluationSummary) {
  return {
    evaluatedAt: summary.evaluatedAt.toString(),
    waitingCount: summary.waitingCount,
    appliedCount: summary.escalated.length,
    escalated: summary.escalated.map((applied) => ({
      patientId: applied.patientId,
      escalatedAt: applied.record.escalatedAt.toString(),
      fromCategory: applied.record.fromCategory.label,
      toCategory: applied.record.toCategory.label,
      waitingMinutes: applied.record.waitingMinutes,
      thresholdMinutes: applied.record.thresholdMinutes,
      rule: applied.record.rule,
      reason: applied.record.reason,
    })),
  };
}

/** Respuesta de la asignación de box; `lastAttempt` solo cuando quedó pendiente. */
export function presentBedAssignment(result: AssignBedResult) {
  if (result.kind === 'ASSIGNED') {
    return {
      status: result.status,
      box: result.box,
      attempts: result.attempts,
      idempotencyKey: result.idempotencyKey,
    };
  }
  return {
    status: result.status,
    box: null,
    attempts: result.attempts,
    idempotencyKey: result.idempotencyKey,
    lastAttempt: result.lastAttempt,
  };
}

export function presentPendingBedAssignments(pending: readonly RecordedBedAssignment[]) {
  return {
    total: pending.length,
    pending: pending.map((item) => ({
      patientId: item.patientId,
      status: item.status,
      idempotencyKey: item.idempotencyKey,
      attempts: item.attempts,
      lastFailure: item.lastFailure,
      updatedAt: item.updatedAt.toString(),
    })),
  };
}

export function presentBedReconciliation(summary: BedReconciliationSummary) {
  return {
    reconciledCount: summary.reconciled.length,
    retriedAssignedCount: summary.retriedAssigned.length,
    remainingPendingCount: summary.remainingPending.length,
    reconciled: summary.reconciled,
    retriedAssigned: summary.retriedAssigned,
    remainingPending: summary.remainingPending.map((item) => ({
      patientId: item.patientId,
      idempotencyKey: item.idempotencyKey,
      attempts: item.attempts,
      lastFailure: item.lastFailure,
      updatedAt: item.updatedAt.toString(),
    })),
  };
}

export function presentAlerts(alerts: readonly SaturationAlert[]) {
  return {
    total: alerts.length,
    alerts: alerts.map((alert) => ({
      at: alert.at.toString(),
      category: alert.category.label,
      waitingCount: alert.waitingCount,
      threshold: alert.threshold,
      cooldownMinutes: alert.cooldownMinutes,
      patientIds: alert.patientIds,
      reason: alert.reason,
    })),
  };
}

export function presentAudit(entries: readonly RecordedAuditEntry[]) {
  return {
    total: entries.length,
    entries: entries.map((entry) => ({
      sequence: entry.sequence,
      kind: entry.kind,
      at: entry.at.toString(),
      patientId: entry.patientId,
      eventId: entry.eventId,
      reason: entry.reason,
      details: entry.details,
    })),
  };
}
