import type { EscalationRecord } from '../../domain/patient/escalation-record';
import type { EscalationPolicy } from '../../domain/policies/escalation-policy';
import type { ClinicalTime } from '../../domain/value-objects/clinical-time';
import type { PatientId } from '../../domain/value-objects/identifiers';
import type { AuditEntry } from '../ports/audit-log.port';
import type { Clock } from '../ports/clock.port';
import type { UnitOfWork } from '../ports/unit-of-work.port';
import type { WaitingEpisodesReader } from '../ports/waiting-episodes.reader.port';

export interface AppliedEscalation {
  readonly patientId: PatientId;
  readonly record: EscalationRecord;
}

export interface EscalationEvaluationSummary {
  /** Único instante de evaluación usado para todos los pacientes. */
  readonly evaluatedAt: ClinicalTime;
  /** Pacientes en espera leídos para la evaluación. */
  readonly waitingCount: number;
  /** Escalamientos confirmados en esta ejecución (orden de lectura). */
  readonly escalated: readonly AppliedEscalation[];
}

/**
 * Caso de uso: evaluar escalamientos por tiempo de espera (VF-007, R4).
 *
 * - Lee el reloj **una vez**: todos los pacientes se evalúan en el mismo instante.
 * - Preselecciona con la política sobre la lectura de pacientes en espera y, por cada candidato,
 *   abre una unidad de trabajo que **vuelve a leer** el episodio, re-evalúa la política sobre el
 *   estado vigente, registra el escalamiento (`PatientEpisode.recordEscalation` valida las
 *   invariantes), guarda y audita `CATEGORY_ESCALATED`. Episodio y auditoría se confirman juntos.
 * - Es idempotente: un episodio ya escalado, atendido o cerrado no vuelve a escalar.
 * - Un fallo de un puerto (o una modificación concurrente detectada por la versión optimista)
 *   se propaga: esa transacción no confirma nada y las ya confirmadas se mantienen; repetir la
 *   evaluación es seguro.
 * - No calcula la cola: la cola (VF-006) usa la categoría efectiva ya persistida.
 */
export class EvaluateEscalationsUseCase {
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly reader: WaitingEpisodesReader,
    private readonly clock: Clock,
    private readonly policy: EscalationPolicy,
  ) {}

  async execute(): Promise<EscalationEvaluationSummary> {
    const evaluatedAt = this.clock.now();
    const waiting = await this.reader.findWaiting();
    const candidates = waiting
      .filter((episode) => this.policy.evaluate(episode, evaluatedAt) !== null)
      .map((episode) => episode.patientId);

    const escalated: AppliedEscalation[] = [];
    for (const patientId of candidates) {
      const applied = await this.escalate(patientId, evaluatedAt);
      if (applied !== null) {
        escalated.push(applied);
      }
    }
    return { evaluatedAt, waitingCount: waiting.length, escalated };
  }

  private escalate(patientId: PatientId, now: ClinicalTime): Promise<AppliedEscalation | null> {
    return this.unitOfWork.run(async ({ episodes, audit }) => {
      const episode = await episodes.findByPatientId(patientId);
      // El estado pudo cambiar desde la lectura (atención iniciada, otro evaluador ya escaló).
      const record = episode === null ? null : this.policy.evaluate(episode, now);
      if (episode === null || record === null) {
        return null;
      }
      episode.recordEscalation(record);
      await episodes.save(episode);
      await audit.append(escalationAuditEntry(patientId, record));
      return { patientId, record };
    });
  }
}

/** Entrada `CATEGORY_ESCALATED` con la evidencia completa (compartida con las reglas por evento). */
export function escalationAuditEntry(patientId: PatientId, record: EscalationRecord): AuditEntry {
  return {
    kind: 'CATEGORY_ESCALATED',
    at: record.escalatedAt,
    patientId,
    eventId: null,
    reason: record.reason,
    details: {
      rule: record.rule,
      fromCategory: record.fromCategory.label,
      toCategory: record.toCategory.label,
      waitingMinutes: record.waitingMinutes,
      thresholdMinutes: record.thresholdMinutes,
    },
  };
}
