import {
  runEmergencyOperationsDemo,
  type DemoStepQueueItem,
  type EmergencyOperationsDemoReport,
} from '../../application/demo/emergency-operations-demo';
import { ClinicalTime } from '../../domain/value-objects/clinical-time';
import { patientId } from '../../domain/value-objects/identifiers';
import { HttpBedAssignmentGateway } from '../beds/http-bed-assignment.gateway';
import { ManualClock } from '../clock/manual-clock';
import { InMemoryAuditTrailReader } from '../persistence/in-memory/in-memory-audit-trail.reader';
import { InMemoryUnitOfWork } from '../persistence/in-memory/in-memory-unit-of-work';
import { InMemoryWaitingEpisodesReader } from '../persistence/in-memory/in-memory-waiting-episodes.reader';
import { startScriptedDemoBedsServer } from './demo-beds-http-server';

export interface DemoCliOptions {
  readonly json: boolean;
}

export function parseDemoCliArgs(argv: readonly string[]): DemoCliOptions {
  return {
    json: argv.includes('--json'),
  };
}

/** Ejecuta la demo completa sobre HTTP real (loopback) y almacenamiento en memoria aislado. */
export async function executeEmergencyOperationsDemoCli(): Promise<EmergencyOperationsDemoReport> {
  const uow = new InMemoryUnitOfWork();
  const waitingReader = new InMemoryWaitingEpisodesReader(uow);
  const auditReader = new InMemoryAuditTrailReader(uow);
  const clock = new ManualClock(ClinicalTime.parse('2030-05-10T08:00'));

  const immediateServer = await startScriptedDemoBedsServer({
    failuresBeforeSuccess: 0,
    boxPrefix: 'BOX-A',
  });
  const flakyServer = await startScriptedDemoBedsServer({
    failuresBeforeSuccess: 2,
    boxPrefix: 'BOX-B',
  });
  const downServer = await startScriptedDemoBedsServer({
    failuresBeforeSuccess: 0,
    alwaysUnavailable: true,
    boxPrefix: 'BOX-C',
  });

  try {
    return await runEmergencyOperationsDemo({
      unitOfWork: uow,
      waitingReader,
      auditReader,
      clock,
      bedGateways: {
        immediateSuccess: new HttpBedAssignmentGateway({ baseUrl: immediateServer.baseUrl }),
        flakyTwoFailuresThenSuccess: new HttpBedAssignmentGateway({ baseUrl: flakyServer.baseUrl }),
        persistentUnavailable: new HttpBedAssignmentGateway({ baseUrl: downServer.baseUrl }),
      },
      readRecordedBedAssignment: (patient) =>
        Promise.resolve(uow.state.bedAssignments.get(patientId(patient)) ?? null),
      listSaturationAlertTimes: () =>
        Promise.resolve(uow.state.saturationAlerts.map((alert) => alert.at.toString())),
    });
  } finally {
    await Promise.all([immediateServer.close(), flakyServer.close(), downServer.close()]);
  }
}

export function formatDemoReportText(report: EmergencyOperationsDemoReport): string {
  const lines: string[] = [
    '========================================================================',
    '  VitalFlow — Emergency Operations Engine (Demo determinista sintética)',
    `  Fecha ficticia: ${report.syntheticDate} | 100 % casos de uso reales`,
    '========================================================================',
    '',
    `[1] Ingreso de pacientes: ${String(report.step1Arrivals.length)} llegadas aceptadas (${report.step1Arrivals.map(eventIdOf).join(', ')})`,
    `[2] Clasificación triage: ${String(report.step2Triages.length)} triages aceptados (${report.step2Triages.map(eventIdOf).join(', ')})`,
    '',
    `[3] Cola priorizada (${report.step3InitialQueue.evaluatedAt}):`,
    ...report.step3InitialQueue.items.map(formatQueueLine),
    '',
    `[4] SLA excedidos detectados (${String(report.step4SlaBreaches.length)}):`,
    ...report.step4SlaBreaches.map(
      (item) =>
        `    - ${item.patientId} (${item.originalCategory}): espera ${String(item.waitingMinutes)} min > objetivo ${String(item.targetMinutes)} min (+${String(item.breachMinutes)} min)`,
    ),
    '',
    `[5] Escalamiento automático (${report.step5Escalations.evaluatedAt}): ${String(report.step5Escalations.appliedCount)} aplicados (reevaluación idempotente: ${String(report.step5Escalations.repeatEvaluationAppliedCount)})`,
    ...report.step5Escalations.updatedQueue.map(formatQueueLine),
    '',
    `[6] Motivo de escalamiento en bitácora (${report.step6EscalationReason.patientId}):`,
    `    "${report.step6EscalationReason.reason}"`,
    '',
    `[7] Evento duplicado ignorado: ${eventIdOf(report.step7DuplicateIgnored)} -> ${report.step7DuplicateIgnored.outcome} (sin efectos de negocio)`,
    `[8] Evento inválido rechazado: ${eventIdOf(report.step8InvalidRejected)} -> ${report.step8InvalidRejected.outcome}` +
      (report.step8InvalidRejected.outcome === 'REJECTED_STATE'
        ? ` (${report.step8InvalidRejected.code})`
        : ''),
    '',
    `[9] Asignación de box exitosa (${report.step9ImmediateBedAssignment.patientId}): ` +
      formatBedResult(
        report.step9ImmediateBedAssignment.result,
        report.step9ImmediateBedAssignment.remoteAssignmentsForPatient,
      ),
    `[10] Asignación tras 2 fallas HTTP 503 (${report.step10RetryRecoveryBedAssignment.patientId}): ` +
      formatBedResult(
        report.step10RetryRecoveryBedAssignment.result,
        report.step10RetryRecoveryBedAssignment.remoteAssignmentsForPatient,
      ),
    `[11] Agotamiento de reintentos (${report.step11ExhaustedRetriesBedAssignment.patientId}): ` +
      formatBedResult(
        report.step11ExhaustedRetriesBedAssignment.result,
        report.step11ExhaustedRetriesBedAssignment.remoteAssignmentsForPatient,
      ),
    `[12] Paciente pendiente de box (${report.step12PendingBoxVerification.patientId}): ` +
      `estado persistido=${report.step12PendingBoxVerification.persistedRecord.status}, ` +
      `sigue en cola=${String(report.step12PendingBoxVerification.stillInWaitingQueue)} ` +
      `(posición #${String(report.step12PendingBoxVerification.queuePosition ?? '-')}), ` +
      `auditoría=${String(report.step12PendingBoxVerification.auditAttemptEntries)} intentos + ` +
      `${String(report.step12PendingBoxVerification.auditPendingEntries)} pendiente`,
    '',
    `[13] Alerta de saturación (C3 efectivas >= 5, enfriamiento 60 min): ` +
      `emitidas=${String(report.step13SaturationAlert.emittedAlertTimes.length)} ` +
      `[${report.step13SaturationAlert.emittedAlertTimes.join(', ')}], ` +
      `enfriamiento respetado=${String(report.step13SaturationAlert.cooldownPreventedSecondAlert)} ` +
      `(con ${String(report.step13SaturationAlert.waitingC3CountAtCooldownCheck)} C3 en espera)`,
    '',
    '[14] Resumen de métricas operacionales (sin PII) y auditoría:',
    `    Eventos: ACCEPTED=${String(report.step14Summary.metrics.eventsByOutcome.ACCEPTED)}, ` +
      `DUPLICATE=${String(report.step14Summary.metrics.eventsByOutcome.DUPLICATE)}, ` +
      `REJECTED_STATE=${String(report.step14Summary.metrics.eventsByOutcome.REJECTED_STATE)}`,
    `    Conector de camas: intentos=${String(report.step14Summary.metrics.bedConnector.totalAttempts)}, ` +
      `HTTP 503=${String(report.step14Summary.metrics.bedConnector.unavailable503Attempts)} ` +
      `(tasa 503=${(report.step14Summary.metrics.bedConnector.rate503 * 100).toFixed(1)} %), ` +
      `ASSIGNED=${String(report.step14Summary.metrics.bedConnector.assignedResults)}, ` +
      `PENDING_BOX=${String(report.step14Summary.metrics.bedConnector.pendingBoxResults)}`,
    `    Alertas de saturación: ${String(report.step14Summary.metrics.saturationAlertsTotal)} | ` +
      `Entradas de auditoría: ${String(report.step14Summary.auditTotalEntries)}`,
    `    Auditoría por tipo: ${JSON.stringify(report.step14Summary.auditCountsByKind)}`,
  ];
  return lines.join('\n');
}

function eventIdOf(result: EmergencyOperationsDemoReport['step7DuplicateIgnored']): string {
  return result.outcome === 'REJECTED_STRUCTURAL' ? (result.rawEventId ?? '-') : result.eventId;
}

function formatQueueLine(item: DemoStepQueueItem): string {
  const escTag = item.escalated ? ` (escalada desde ${item.originalCategory})` : '';
  const slaTag = item.targetExceeded
    ? `SLA EXCEDIDO (+${String(item.breachMinutes)} min)`
    : 'en objetivo';
  return `    #${String(item.position)} ${item.patientId} | ${item.effectiveCategory}${escTag} | espera ${String(item.waitingMinutes)} min / obj ${String(item.targetMinutes)} min | ${slaTag}`;
}

function formatBedResult(
  result: EmergencyOperationsDemoReport['step9ImmediateBedAssignment']['result'],
  remoteCount: number,
): string {
  if (result.kind === 'ASSIGNED') {
    return `${result.status} -> ${result.box} en ${String(result.attempts)} intento(s), clave="${result.idempotencyKey}", asignaciones en GET /estado=${String(remoteCount)}`;
  }
  return `${result.status} tras ${String(result.attempts)} intento(s) (último=${result.lastAttempt.kind}), clave="${result.idempotencyKey}", asignaciones en GET /estado=${String(remoteCount)}`;
}

async function main(): Promise<void> {
  const options = parseDemoCliArgs(process.argv.slice(2));
  const report = await executeEmergencyOperationsDemoCli();
  const output = options.json ? JSON.stringify(report, null, 2) : formatDemoReportText(report);
  process.stdout.write(`${output}\n`);
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Error en demo de VitalFlow: ${message}\n`);
    process.exitCode = 1;
  });
}
