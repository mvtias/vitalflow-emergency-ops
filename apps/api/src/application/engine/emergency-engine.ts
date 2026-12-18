import { OperationalRules } from '../alerts/operational-rules';
import type { SaturationAlert } from '../../domain/alerts/saturation-policy';
import { AssignBedUseCase, type AssignBedResult } from '../beds/assign-bed.use-case';
import { BedAssignmentRecorder } from '../beds/bed-assignment.recorder';
import {
  ReconcileBedAssignmentsUseCase,
  type ReconciledAssignment,
} from '../beds/reconcile-bed-assignments.use-case';
import type { RecordedBedAssignment } from '../../domain/beds/bed-assignment-record';
import {
  EvaluateEscalationsUseCase,
  type EscalationEvaluationSummary,
} from '../escalation/evaluate-escalations.use-case';
import type { EventProcessingResult } from '../events/event-processing-result';
import { ProcessEmergencyEventUseCase } from '../events/process-emergency-event.use-case';
import { GetWaitingQueueUseCase } from '../queue/get-waiting-queue.use-case';
import type { AuditEntryKind } from '../ports/audit-log.port';
import type { AuditTrailReader, RecordedAuditEntry } from '../ports/audit-trail.reader.port';
import type { BedAssignmentGateway } from '../ports/bed-assignment.gateway.port';
import type { Clock } from '../ports/clock.port';
import { NOOP_METRICS_SINK, type OperationalMetricsSink } from '../ports/operational-metrics.port';
import type { SaturationAlertStore } from '../ports/saturation-alert.store.port';
import type { UnitOfWork } from '../ports/unit-of-work.port';
import type { WaitingEpisodesReader } from '../ports/waiting-episodes.reader.port';
import { EscalationPolicy } from '../../domain/policies/escalation-policy';
import { BedAssignmentStatus } from '../../domain/beds/bed-assignment';
import type { TargetTimePolicy } from '../../domain/policies/target-time-policy';
import type { WaitingQueue } from '../../domain/queue/waiting-queue';
import { ClinicalTime } from '../../domain/value-objects/clinical-time';
import { eventId, patientId } from '../../domain/value-objects/identifiers';
import { isPlainObject } from '@vitalflow/shared';

/**
 * Identificador de inyección del motor (símbolo agnóstico de framework). La composición lo provee
 * en el arranque y los adaptadores entrantes lo consumen sin conocer la infraestructura.
 */
export const EMERGENCY_ENGINE = Symbol('EMERGENCY_ENGINE');

/** Dependencias del motor: puertos hexagonales (implementados por la infraestructura). */
export interface EmergencyEngineDeps {
  readonly unitOfWork: UnitOfWork;
  readonly waitingEpisodes: WaitingEpisodesReader;
  readonly auditTrail: AuditTrailReader;
  readonly saturationAlerts: Pick<SaturationAlertStore, 'list'>;
  readonly bedGateway: BedAssignmentGateway;
  readonly targets: TargetTimePolicy;
  /** Reloj del servicio, usado cuando la solicitud no trae una hora clínica explícita. */
  readonly clock: Clock;
  readonly metrics?: OperationalMetricsSink;
}

/** Filtro de la bitácora expresado con texto (los identificadores se validan en el dominio). */
export interface AuditQuery {
  readonly patientId?: string;
  readonly eventId?: string;
  readonly kinds?: readonly AuditEntryKind[];
  readonly limit?: number;
}

/** Resultado de una pasada de reconciliación y recuperación de pendientes de box. */
export interface BedReconciliationSummary {
  readonly reconciled: readonly ReconciledAssignment[];
  readonly retriedAssigned: readonly ReconciledAssignment[];
  readonly remainingPending: readonly RecordedBedAssignment[];
}

/**
 * Fachada de aplicación del motor de operaciones de urgencia (VF-022).
 *
 * Expone las operaciones que consumen los adaptadores HTTP y delega en los casos de uso existentes
 * sin duplicar reglas. Cada operación recibe, si corresponde, la hora clínica explícita de la
 * solicitud (`YYYY-MM-DDTHH:mm`); sin ella usa el reloj del servicio. Los errores de dominio
 * (`DomainError`) se propagan tal cual para que el adaptador los traduzca a HTTP.
 */
export class EmergencyEngine {
  private readonly escalationPolicy: EscalationPolicy;
  private readonly operationalRules: OperationalRules;
  private readonly metrics: OperationalMetricsSink;

  constructor(private readonly deps: EmergencyEngineDeps) {
    this.escalationPolicy = new EscalationPolicy(deps.targets);
    this.operationalRules = new OperationalRules(this.escalationPolicy);
    this.metrics = deps.metrics ?? NOOP_METRICS_SINK;
  }

  /**
   * Procesa un evento de urgencia. Su `fecha_hora` es el reloj de la transacción (auditoría y reglas
   * operacionales). Si la fecha no es válida, el evento se rechaza igualmente y se audita.
   */
  ingestEvent(record: unknown): Promise<EventProcessingResult> {
    const useCase = new ProcessEmergencyEventUseCase(
      this.deps.unitOfWork,
      eventClock(record, this.deps.clock),
      this.operationalRules,
      this.metrics,
    );
    return useCase.processRecord(record);
  }

  /**
   * Cola de espera evaluada en el instante indicado (o en el del servicio). Los métodos que validan
   * entradas son `async` para que un error de dominio siempre llegue como rechazo de promesa.
   */
  async queue(at: string | null): Promise<WaitingQueue> {
    const useCase = new GetWaitingQueueUseCase(
      this.deps.waitingEpisodes,
      this.clockAt(at),
      this.deps.targets,
      this.metrics,
    );
    return useCase.execute();
  }

  /** Aplica los escalamientos vigentes (R4) en el instante indicado (o en el del servicio). */
  async evaluateEscalations(at: string | null): Promise<EscalationEvaluationSummary> {
    const useCase = new EvaluateEscalationsUseCase(
      this.deps.unitOfWork,
      this.deps.waitingEpisodes,
      this.clockAt(at),
      this.escalationPolicy,
    );
    return useCase.execute();
  }

  /**
   * Solicita un box al sistema de camas con la política resiliente (R5/R6): reintentos con la
   * misma clave, `ASSIGNED` o `PENDING_BOX`, y registro persistente con auditoría. Si el paciente ya
   * tiene un box asignado en `bed_assignments`, devuelve esa asignación sin repetir la llamada ni
   * duplicar entradas en la bitácora.
   */
  async assignBed(patient: string): Promise<AssignBedResult> {
    const id = patientId(patient);
    const existing = await this.deps.unitOfWork.run((ports) =>
      ports.bedAssignments.findByPatientId(id),
    );
    if (existing !== null && existing.status === BedAssignmentStatus.ASSIGNED) {
      return {
        kind: 'ASSIGNED',
        status: BedAssignmentStatus.ASSIGNED,
        box: existing.box,
        attempts: existing.attempts,
        idempotencyKey: existing.idempotencyKey,
      };
    }
    const useCase = new AssignBedUseCase(
      this.deps.bedGateway,
      this.metrics,
      new BedAssignmentRecorder(this.deps.unitOfWork, this.deps.clock),
    );
    return useCase.execute(id);
  }

  /** Lista los pacientes actualmente en `PENDING_BOX`, en orden determinista de paciente. */
  listPendingBedAssignments(): Promise<readonly RecordedBedAssignment[]> {
    return this.deps.unitOfWork.run((ports) => ports.bedAssignments.findPending());
  }

  /**
   * Recuperación de pendientes de box tras una caída del sistema de camas:
   * 1. Reconcilia contra `GET /estado` (`ReconcileBedAssignmentsUseCase`) por si un timeout ocultó
   *    una asignación ya confirmada.
   * 2. Si `retryUnresolved` es `true`, reintenta `AssignBedUseCase` para cada paciente que sigue
   *    pendiente usando la misma clave idempotente `asignacion-<paciente_id>`.
   */
  async reconcilePendingBeds(retryUnresolved = true): Promise<BedReconciliationSummary> {
    const reconcileUseCase = new ReconcileBedAssignmentsUseCase(
      this.deps.bedGateway,
      this.deps.unitOfWork,
      this.deps.clock,
    );
    const reconciled = await reconcileUseCase.execute();

    const retriedAssigned: ReconciledAssignment[] = [];
    if (retryUnresolved) {
      const stillPending = await this.listPendingBedAssignments();
      const assignUseCase = new AssignBedUseCase(
        this.deps.bedGateway,
        this.metrics,
        new BedAssignmentRecorder(this.deps.unitOfWork, this.deps.clock),
      );
      for (const pending of stillPending) {
        const result = await assignUseCase.execute(pending.patientId);
        if (result.kind === 'ASSIGNED') {
          retriedAssigned.push({ patientId: pending.patientId, box: result.box });
        }
      }
    }

    const remainingPending = await this.listPendingBedAssignments();
    return { reconciled, retriedAssigned, remainingPending };
  }

  /** Alertas de saturación emitidas, en orden cronológico (R7). */
  saturationAlerts(): Promise<readonly SaturationAlert[]> {
    return this.deps.saturationAlerts.list();
  }

  /** Bitácora de decisiones, en orden de registro, con filtros opcionales. */
  async auditTrail(query: AuditQuery): Promise<readonly RecordedAuditEntry[]> {
    return this.deps.auditTrail.find(
      {
        ...(query.patientId === undefined ? {} : { patientId: patientId(query.patientId) }),
        ...(query.eventId === undefined ? {} : { eventId: eventId(query.eventId) }),
        ...(query.kinds === undefined ? {} : { kinds: query.kinds }),
      },
      query.limit,
    );
  }

  private clockAt(at: string | null): Clock {
    return at === null ? this.deps.clock : fixedClock(ClinicalTime.parse(at));
  }
}

function fixedClock(at: ClinicalTime): Clock {
  return { now: () => at };
}

/** Usa `fecha_hora` del evento como reloj; si no es una hora válida, cae al reloj del servicio. */
function eventClock(record: unknown, fallback: Clock): Clock {
  if (isPlainObject(record) && typeof record['fecha_hora'] === 'string') {
    try {
      return fixedClock(ClinicalTime.parse(record['fecha_hora']));
    } catch {
      return fallback;
    }
  }
  return fallback;
}
