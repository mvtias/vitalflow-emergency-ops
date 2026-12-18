import type { TargetTimesConfig } from '@vitalflow/shared';
import { OperationalRules } from '../alerts/operational-rules';
import { AuditTrailQueries, type EscalationExplanation } from '../audit/audit-trail.queries';
import { AssignBedUseCase, type AssignBedResult } from '../beds/assign-bed.use-case';
import { BedAssignmentRecorder } from '../beds/bed-assignment.recorder';
import { EvaluateEscalationsUseCase } from '../escalation/evaluate-escalations.use-case';
import type { EventProcessingResult } from '../events/event-processing-result';
import { ProcessEmergencyEventUseCase } from '../events/process-emergency-event.use-case';
import { ObservableBedAssignmentGateway } from '../observability/observable-bed-assignment.gateway';
import {
  InMemoryOperationalMetricsCollector,
  type OperationalMetricsSnapshot,
} from '../observability/operational-metrics.collector';
import type { AuditEntryKind } from '../ports/audit-log.port';
import type { AuditTrailReader } from '../ports/audit-trail.reader.port';
import type { BedAssignmentGateway } from '../ports/bed-assignment.gateway.port';
import type { Clock } from '../ports/clock.port';
import type { UnitOfWork } from '../ports/unit-of-work.port';
import type { WaitingEpisodesReader } from '../ports/waiting-episodes.reader.port';
import { GetWaitingQueueUseCase } from '../queue/get-waiting-queue.use-case';
import type { RecordedBedAssignment } from '../../domain/beds/bed-assignment-record';
import { EscalationPolicy } from '../../domain/policies/escalation-policy';
import { TargetTimePolicy } from '../../domain/policies/target-time-policy';
import type { WaitingQueue } from '../../domain/queue/waiting-queue';
import { ClinicalTime } from '../../domain/value-objects/clinical-time';
import { patientId } from '../../domain/value-objects/identifiers';

/** Reloj controlable para avanzar el tiempo clínico sintético en la demo. */
export interface DemoClock extends Clock {
  advanceTo(instant: ClinicalTime): void;
}

/** Conjunto de gateways de camas para ejercitar éxito, recuperación 2×503 y falla persistente. */
export interface DemoBedGateways {
  readonly immediateSuccess: BedAssignmentGateway;
  readonly flakyTwoFailuresThenSuccess: BedAssignmentGateway;
  readonly persistentUnavailable: BedAssignmentGateway;
}

/** Dependencias inyectables de la demo determinista (puertos hexagonales, sin framework). */
export interface EmergencyOperationsDemoDeps {
  readonly unitOfWork: UnitOfWork;
  readonly waitingReader: WaitingEpisodesReader;
  readonly auditReader: AuditTrailReader;
  readonly clock: DemoClock;
  readonly bedGateways: DemoBedGateways;
  readonly readRecordedBedAssignment: (patient: string) => Promise<RecordedBedAssignment | null>;
  readonly listSaturationAlertTimes: () => Promise<readonly string[]>;
  readonly targetsConfig?: TargetTimesConfig;
}

/** Tiempos objetivo del enunciado (minutos desde triage hasta inicio de atención). */
export const DEMO_TARGET_TIMES_CONFIG: TargetTimesConfig = {
  unidad: 'minutos desde el triage hasta el inicio de atención',
  objetivo: { C1: 0, C2: 10, C3: 60, C4: 120, C5: 240 },
};

export interface DemoStepQueueItem {
  readonly position: number;
  readonly patientId: string;
  readonly originalCategory: string;
  readonly effectiveCategory: string;
  readonly escalated: boolean;
  readonly waitingMinutes: number;
  readonly targetMinutes: number;
  readonly targetExceeded: boolean;
  readonly breachMinutes: number;
}

export interface EmergencyOperationsDemoReport {
  readonly syntheticDate: string;
  readonly step1Arrivals: readonly EventProcessingResult[];
  readonly step2Triages: readonly EventProcessingResult[];
  readonly step3InitialQueue: {
    readonly evaluatedAt: string;
    readonly items: readonly DemoStepQueueItem[];
  };
  readonly step4SlaBreaches: readonly DemoStepQueueItem[];
  readonly step5Escalations: {
    readonly evaluatedAt: string;
    readonly appliedCount: number;
    readonly repeatEvaluationAppliedCount: number;
    readonly updatedQueue: readonly DemoStepQueueItem[];
  };
  readonly step6EscalationReason: EscalationExplanation;
  readonly step7DuplicateIgnored: EventProcessingResult;
  readonly step8InvalidRejected: EventProcessingResult;
  readonly step9ImmediateBedAssignment: {
    readonly patientId: string;
    readonly result: AssignBedResult;
    readonly remoteAssignmentsForPatient: number;
  };
  readonly step10RetryRecoveryBedAssignment: {
    readonly patientId: string;
    readonly result: AssignBedResult;
    readonly remoteAssignmentsForPatient: number;
  };
  readonly step11ExhaustedRetriesBedAssignment: {
    readonly patientId: string;
    readonly result: AssignBedResult;
    readonly remoteAssignmentsForPatient: number;
  };
  readonly step12PendingBoxVerification: {
    readonly patientId: string;
    readonly persistedRecord: RecordedBedAssignment;
    readonly stillInWaitingQueue: boolean;
    readonly queuePosition: number | null;
    readonly auditAttemptEntries: number;
    readonly auditPendingEntries: number;
  };
  readonly step13SaturationAlert: {
    readonly emittedAlertTimes: readonly string[];
    readonly alertEmittedAtThreshold: boolean;
    readonly cooldownPreventedSecondAlert: boolean;
    readonly waitingC3CountAtCooldownCheck: number;
  };
  readonly step14Summary: {
    readonly metrics: OperationalMetricsSnapshot;
    readonly auditTotalEntries: number;
    readonly auditCountsByKind: Readonly<Partial<Record<AuditEntryKind, number>>>;
  };
}

/**
 * Ejecuta la demostración determinista de 14 pasos de VitalFlow utilizando exclusivamente datos
 * sintéticos propios (fecha ficticia `2030-05-10`, pacientes `PAC-DEMO-##`) y los casos de uso
 * reales del motor sin duplicar reglas de negocio ni hardcodear resultados.
 */
export async function runEmergencyOperationsDemo(
  deps: EmergencyOperationsDemoDeps,
): Promise<EmergencyOperationsDemoReport> {
  const targets = TargetTimePolicy.fromConfig(deps.targetsConfig ?? DEMO_TARGET_TIMES_CONFIG);
  const escalationPolicy = new EscalationPolicy(targets);
  const operationalRules = new OperationalRules(escalationPolicy);
  const metrics = new InMemoryOperationalMetricsCollector();

  const processEvent = new ProcessEmergencyEventUseCase(
    deps.unitOfWork,
    deps.clock,
    operationalRules,
    metrics,
  );
  const getQueue = new GetWaitingQueueUseCase(deps.waitingReader, deps.clock, targets, metrics);
  const evaluateEscalations = new EvaluateEscalationsUseCase(
    deps.unitOfWork,
    deps.waitingReader,
    deps.clock,
    escalationPolicy,
  );
  const auditQueries = new AuditTrailQueries(deps.auditReader);
  const recorder = new BedAssignmentRecorder(deps.unitOfWork, deps.clock);

  const syntheticDate = '2030-05-10';
  const sendLine = async (
    record: Record<string, string | number>,
  ): Promise<EventProcessingResult> => {
    return processEvent.processLine(JSON.stringify(record));
  };

  // Paso 1 y Paso 2 — Ingreso y clasificación mediante triage (4 pacientes sintéticos)
  const step1Arrivals: EventProcessingResult[] = [];
  const step2Triages: EventProcessingResult[] = [];

  deps.clock.advanceTo(ClinicalTime.parse('2030-05-10T08:00'));
  step1Arrivals.push(
    await sendLine({
      event_id: 'EV-DEMO-001',
      paciente_id: 'PAC-DEMO-01',
      tipo: 'llegada',
      fecha_hora: '2030-05-10T08:00',
    }),
  );
  deps.clock.advanceTo(ClinicalTime.parse('2030-05-10T08:05'));
  const pac01TriageEvent = {
    event_id: 'EV-DEMO-002',
    paciente_id: 'PAC-DEMO-01',
    tipo: 'triage',
    categoria: 4,
    fecha_hora: '2030-05-10T08:05',
  };
  step2Triages.push(await sendLine(pac01TriageEvent));

  deps.clock.advanceTo(ClinicalTime.parse('2030-05-10T10:00'));
  step1Arrivals.push(
    await sendLine({
      event_id: 'EV-DEMO-003',
      paciente_id: 'PAC-DEMO-02',
      tipo: 'llegada',
      fecha_hora: '2030-05-10T10:00',
    }),
  );
  deps.clock.advanceTo(ClinicalTime.parse('2030-05-10T10:05'));
  step2Triages.push(
    await sendLine({
      event_id: 'EV-DEMO-004',
      paciente_id: 'PAC-DEMO-02',
      tipo: 'triage',
      categoria: 3,
      fecha_hora: '2030-05-10T10:05',
    }),
  );

  deps.clock.advanceTo(ClinicalTime.parse('2030-05-10T11:00'));
  step1Arrivals.push(
    await sendLine({
      event_id: 'EV-DEMO-005',
      paciente_id: 'PAC-DEMO-04',
      tipo: 'llegada',
      fecha_hora: '2030-05-10T11:00',
    }),
  );
  deps.clock.advanceTo(ClinicalTime.parse('2030-05-10T11:05'));
  step2Triages.push(
    await sendLine({
      event_id: 'EV-DEMO-006',
      paciente_id: 'PAC-DEMO-04',
      tipo: 'triage',
      categoria: 4,
      fecha_hora: '2030-05-10T11:05',
    }),
  );

  deps.clock.advanceTo(ClinicalTime.parse('2030-05-10T11:06'));
  step1Arrivals.push(
    await sendLine({
      event_id: 'EV-DEMO-007',
      paciente_id: 'PAC-DEMO-03',
      tipo: 'llegada',
      fecha_hora: '2030-05-10T11:06',
    }),
  );
  deps.clock.advanceTo(ClinicalTime.parse('2030-05-10T11:10'));
  step2Triages.push(
    await sendLine({
      event_id: 'EV-DEMO-008',
      paciente_id: 'PAC-DEMO-03',
      tipo: 'triage',
      categoria: 2,
      fecha_hora: '2030-05-10T11:10',
    }),
  );

  // Paso 3 y Paso 4 — Cola priorizada e identificación de SLA excedidos a las 11:20
  deps.clock.advanceTo(ClinicalTime.parse('2030-05-10T11:20'));
  const initialQueue = await getQueue.execute();
  const initialQueueItems = projectQueue(initialQueue);
  const step4SlaBreaches = initialQueueItems.filter((item) => item.targetExceeded);

  // Paso 5 — Escalamiento automático a las 12:10 (PAC-DEMO-01: 245 min > 2×120 min; PAC-DEMO-02: 125 min > 2×60 min)
  deps.clock.advanceTo(ClinicalTime.parse('2030-05-10T12:10'));
  const firstEscalationPass = await evaluateEscalations.execute();
  const secondEscalationPass = await evaluateEscalations.execute();
  const updatedQueue = projectQueue(await getQueue.execute());

  // Paso 6 — Motivo de escalamiento registrado en la bitácora (sin recalcular reglas)
  const pac01Explanation = await auditQueries.explainPatient(patientId('PAC-DEMO-01'));
  if (pac01Explanation.escalation === null) {
    throw new Error('No se encontró evidencia de escalamiento para PAC-DEMO-01 en la bitácora.');
  }

  // Paso 7 — Evento duplicado ignorado (mismo event_id y misma huella)
  const step7DuplicateIgnored = await sendLine(pac01TriageEvent);

  // Paso 8 — Evento inválido rechazado e informado (alta antes del triage)
  await sendLine({
    event_id: 'EV-DEMO-009',
    paciente_id: 'PAC-DEMO-05',
    tipo: 'llegada',
    fecha_hora: '2030-05-10T12:11',
  });
  deps.clock.advanceTo(ClinicalTime.parse('2030-05-10T12:12'));
  const step8InvalidRejected = await sendLine({
    event_id: 'EV-DEMO-010',
    paciente_id: 'PAC-DEMO-05',
    tipo: 'alta',
    fecha_hora: '2030-05-10T12:12',
  });

  // Paso 9 — Asignación de box exitosa (1 intento)
  const immediateGateway = new ObservableBedAssignmentGateway(
    deps.bedGateways.immediateSuccess,
    metrics,
  );
  const assignImmediate = new AssignBedUseCase(immediateGateway, metrics, recorder);
  const step9Result = await assignImmediate.execute(patientId('PAC-DEMO-03'));
  const step9Remote = (await immediateGateway.listAssignments()).filter(
    (item) => item.patientId === patientId('PAC-DEMO-03'),
  ).length;

  // Paso 10 — Asignación tras dos fallas HTTP 503 (3 intentos, misma clave, un único box)
  const flakyGateway = new ObservableBedAssignmentGateway(
    deps.bedGateways.flakyTwoFailuresThenSuccess,
    metrics,
  );
  const assignFlaky = new AssignBedUseCase(flakyGateway, metrics, recorder);
  const step10Result = await assignFlaky.execute(patientId('PAC-DEMO-02'));
  const step10Remote = (await flakyGateway.listAssignments()).filter(
    (item) => item.patientId === patientId('PAC-DEMO-02'),
  ).length;

  // Paso 11 — Agotamiento de reintentos (3 × HTTP 503 → PENDING_BOX)
  const downGateway = new ObservableBedAssignmentGateway(
    deps.bedGateways.persistentUnavailable,
    metrics,
  );
  const assignDown = new AssignBedUseCase(downGateway, metrics, recorder);
  const step11Result = await assignDown.execute(patientId('PAC-DEMO-01'));
  const step11Remote = (await downGateway.listAssignments()).filter(
    (item) => item.patientId === patientId('PAC-DEMO-01'),
  ).length;

  // Paso 12 — Verificación de paciente pendiente de box (persistido, auditado y en cola)
  const persistedPending = await deps.readRecordedBedAssignment('PAC-DEMO-01');
  if (persistedPending === null) {
    throw new Error('No se encontró registro persistido de asignación de box para PAC-DEMO-01.');
  }
  const queueAfterPending = projectQueue(await getQueue.execute());
  const pac01InQueue = queueAfterPending.find((item) => item.patientId === 'PAC-DEMO-01');
  const pac01AuditAfterPending = await deps.auditReader.find({
    patientId: patientId('PAC-DEMO-01'),
  });
  const auditAttemptEntries = pac01AuditAfterPending.filter(
    (entry) => entry.kind === 'BED_ASSIGNMENT_ATTEMPTED',
  ).length;
  const auditPendingEntries = pac01AuditAfterPending.filter(
    (entry) => entry.kind === 'BED_ASSIGNMENT_PENDING',
  ).length;

  // Paso 13 — Alerta de saturación (5 pacientes C3 efectivos en WAITING_CARE) + enfriamiento 60 min
  // PAC-DEMO-01 ya es C3 efectiva tras su escalamiento; sumamos 4 nuevos pacientes C3 (PAC-DEMO-06..09).
  const c3Cohort = [
    {
      id: 'PAC-DEMO-06',
      arrEv: 'EV-DEMO-011',
      arrAt: '2030-05-10T12:15',
      triEv: 'EV-DEMO-012',
      triAt: '2030-05-10T12:16',
    },
    {
      id: 'PAC-DEMO-07',
      arrEv: 'EV-DEMO-013',
      arrAt: '2030-05-10T12:17',
      triEv: 'EV-DEMO-014',
      triAt: '2030-05-10T12:18',
    },
    {
      id: 'PAC-DEMO-08',
      arrEv: 'EV-DEMO-015',
      arrAt: '2030-05-10T12:19',
      triEv: 'EV-DEMO-016',
      triAt: '2030-05-10T12:20',
    },
    {
      id: 'PAC-DEMO-09',
      arrEv: 'EV-DEMO-017',
      arrAt: '2030-05-10T12:21',
      triEv: 'EV-DEMO-018',
      triAt: '2030-05-10T12:22',
    },
  ] as const;

  for (const patient of c3Cohort) {
    deps.clock.advanceTo(ClinicalTime.parse(patient.arrAt));
    await sendLine({
      event_id: patient.arrEv,
      paciente_id: patient.id,
      tipo: 'llegada',
      fecha_hora: patient.arrAt,
    });
    deps.clock.advanceTo(ClinicalTime.parse(patient.triAt));
    await sendLine({
      event_id: patient.triEv,
      paciente_id: patient.id,
      tipo: 'triage',
      categoria: 3,
      fecha_hora: patient.triAt,
    });
  }
  const alertsAtThreshold = await deps.listSaturationAlertTimes();

  // Un 6.º paciente C3 solo 5 min después (12:27): debe respetar la ventana de enfriamiento de 60 min
  deps.clock.advanceTo(ClinicalTime.parse('2030-05-10T12:26'));
  await sendLine({
    event_id: 'EV-DEMO-019',
    paciente_id: 'PAC-DEMO-10',
    tipo: 'llegada',
    fecha_hora: '2030-05-10T12:26',
  });
  deps.clock.advanceTo(ClinicalTime.parse('2030-05-10T12:27'));
  await sendLine({
    event_id: 'EV-DEMO-020',
    paciente_id: 'PAC-DEMO-10',
    tipo: 'triage',
    categoria: 3,
    fecha_hora: '2030-05-10T12:27',
  });
  const alertsAfterCooldownCheck = await deps.listSaturationAlertTimes();
  const finalQueue = await getQueue.execute();
  const waitingC3CountAtCooldownCheck = finalQueue.entries.filter(
    (entry) => entry.effectiveCategory.value === 3,
  ).length;

  // Paso 14 — Resumen de métricas operacionales (sin PII) y auditoría por tipo
  const allAuditEntries = await deps.auditReader.find({});
  const auditCountsByKind: Partial<Record<AuditEntryKind, number>> = {};
  for (const entry of allAuditEntries) {
    auditCountsByKind[entry.kind] = (auditCountsByKind[entry.kind] ?? 0) + 1;
  }

  return {
    syntheticDate,
    step1Arrivals,
    step2Triages,
    step3InitialQueue: {
      evaluatedAt: initialQueue.evaluatedAt.toString(),
      items: initialQueueItems,
    },
    step4SlaBreaches,
    step5Escalations: {
      evaluatedAt: firstEscalationPass.evaluatedAt.toString(),
      appliedCount: firstEscalationPass.escalated.length,
      repeatEvaluationAppliedCount: secondEscalationPass.escalated.length,
      updatedQueue,
    },
    step6EscalationReason: pac01Explanation.escalation,
    step7DuplicateIgnored,
    step8InvalidRejected,
    step9ImmediateBedAssignment: {
      patientId: 'PAC-DEMO-03',
      result: step9Result,
      remoteAssignmentsForPatient: step9Remote,
    },
    step10RetryRecoveryBedAssignment: {
      patientId: 'PAC-DEMO-02',
      result: step10Result,
      remoteAssignmentsForPatient: step10Remote,
    },
    step11ExhaustedRetriesBedAssignment: {
      patientId: 'PAC-DEMO-01',
      result: step11Result,
      remoteAssignmentsForPatient: step11Remote,
    },
    step12PendingBoxVerification: {
      patientId: 'PAC-DEMO-01',
      persistedRecord: persistedPending,
      stillInWaitingQueue: pac01InQueue !== undefined,
      queuePosition: pac01InQueue?.position ?? null,
      auditAttemptEntries,
      auditPendingEntries,
    },
    step13SaturationAlert: {
      emittedAlertTimes: alertsAfterCooldownCheck,
      alertEmittedAtThreshold: alertsAtThreshold.length === 1,
      cooldownPreventedSecondAlert:
        alertsAtThreshold.length === 1 && alertsAfterCooldownCheck.length === 1,
      waitingC3CountAtCooldownCheck,
    },
    step14Summary: {
      metrics: metrics.snapshot(),
      auditTotalEntries: allAuditEntries.length,
      auditCountsByKind,
    },
  };
}

function projectQueue(queue: WaitingQueue): readonly DemoStepQueueItem[] {
  return queue.entries.map((entry, index) => ({
    position: index + 1,
    patientId: entry.patientId,
    originalCategory: entry.originalCategory.label,
    effectiveCategory: entry.effectiveCategory.label,
    escalated: entry.escalated,
    waitingMinutes: entry.waitingMinutes,
    targetMinutes: entry.targetMinutes,
    targetExceeded: entry.targetExceeded,
    breachMinutes: entry.breachMinutes ?? 0,
  }));
}
