import { runEmergencyOperationsDemo } from './emergency-operations-demo';
import type {
  BedAssignmentAttempt,
  BedAssignmentGateway,
  RemoteBedAssignment,
} from '../ports/bed-assignment.gateway.port';
import { BedAssignmentStatus } from '../../domain/beds/bed-assignment';
import { ClinicalTime } from '../../domain/value-objects/clinical-time';
import { boxId, patientId, type PatientId } from '../../domain/value-objects/identifiers';
import { ManualClock } from '../../infrastructure/clock/manual-clock';
import { InMemoryAuditTrailReader } from '../../infrastructure/persistence/in-memory/in-memory-audit-trail.reader';
import { InMemoryUnitOfWork } from '../../infrastructure/persistence/in-memory/in-memory-unit-of-work';
import { InMemoryWaitingEpisodesReader } from '../../infrastructure/persistence/in-memory/in-memory-waiting-episodes.reader';

class FakeDeterministicBedGateway implements BedAssignmentGateway {
  private readonly assigned = new Map<string, RemoteBedAssignment>();
  private readonly calls = new Map<string, number>();
  private seq = 1;

  constructor(
    private readonly failuresBeforeSuccess: number,
    private readonly alwaysUnavailable = false,
  ) {}

  requestAssignment(patient: PatientId, idempotencyKey: string): Promise<BedAssignmentAttempt> {
    const existing = this.assigned.get(idempotencyKey);
    if (existing !== undefined) {
      return Promise.resolve({ kind: 'ASSIGNED', box: existing.box });
    }
    const callNumber = (this.calls.get(patient) ?? 0) + 1;
    this.calls.set(patient, callNumber);
    if (this.alwaysUnavailable || callNumber <= this.failuresBeforeSuccess) {
      return Promise.resolve({ kind: 'UNAVAILABLE', httpStatus: 503 });
    }
    const assignedBox = boxId(`BOX-UNIT-${String(this.seq++)}`);
    this.assigned.set(idempotencyKey, { patientId: patient, box: assignedBox });
    return Promise.resolve({ kind: 'ASSIGNED', box: assignedBox });
  }

  listAssignments(): Promise<readonly RemoteBedAssignment[]> {
    return Promise.resolve([...this.assigned.values()]);
  }
}

describe('runEmergencyOperationsDemo (VF-022)', () => {
  it('ejecuta los 14 pasos con los casos de uso reales y produce resultados deterministas', async () => {
    const uow = new InMemoryUnitOfWork();
    const report = await runEmergencyOperationsDemo({
      unitOfWork: uow,
      waitingReader: new InMemoryWaitingEpisodesReader(uow),
      auditReader: new InMemoryAuditTrailReader(uow),
      clock: new ManualClock(ClinicalTime.parse('2030-05-10T08:00')),
      bedGateways: {
        immediateSuccess: new FakeDeterministicBedGateway(0),
        flakyTwoFailuresThenSuccess: new FakeDeterministicBedGateway(2),
        persistentUnavailable: new FakeDeterministicBedGateway(0, true),
      },
      readRecordedBedAssignment: (patient) =>
        Promise.resolve(uow.state.bedAssignments.get(patientId(patient)) ?? null),
      listSaturationAlertTimes: () =>
        Promise.resolve(uow.state.saturationAlerts.map((alert) => alert.at.toString())),
    });

    // Pasos 1-2: llegadas y triages aceptados
    expect(report.step1Arrivals.every((r) => r.outcome === 'ACCEPTED')).toBe(true);
    expect(report.step2Triages.every((r) => r.outcome === 'ACCEPTED')).toBe(true);

    // Pasos 3-4: orden de cola inicial y detección de SLA excedidos
    expect(report.step3InitialQueue.items.map((i) => i.patientId)).toEqual([
      'PAC-DEMO-03',
      'PAC-DEMO-02',
      'PAC-DEMO-01',
      'PAC-DEMO-04',
    ]);
    expect(report.step4SlaBreaches.map((i) => i.patientId)).toEqual(['PAC-DEMO-02', 'PAC-DEMO-01']);

    // Pasos 5-6: escalamiento automático, idempotencia y motivo en bitácora
    expect(report.step5Escalations.appliedCount).toBe(2);
    expect(report.step5Escalations.repeatEvaluationAppliedCount).toBe(0);
    expect(report.step6EscalationReason.reason).toBe(
      'escalada de C4 a C3: espera 245 min > 2 x 120 min',
    );

    // Pasos 7-8: duplicado ignorado y alta antes de triage rechazada
    expect(report.step7DuplicateIgnored.outcome).toBe('DUPLICATE');
    expect(report.step8InvalidRejected.outcome).toBe('REJECTED_STATE');
    if (report.step8InvalidRejected.outcome === 'REJECTED_STATE') {
      expect(report.step8InvalidRejected.code).toBe('INVALID_TRANSITION');
    }

    // Pasos 9-11: conector de camas (éxito inmediato, 2×503→éxito, 3×503→PENDING_BOX)
    expect(report.step9ImmediateBedAssignment.result.kind).toBe('ASSIGNED');
    expect(report.step9ImmediateBedAssignment.result.attempts).toBe(1);
    expect(report.step9ImmediateBedAssignment.remoteAssignmentsForPatient).toBe(1);

    expect(report.step10RetryRecoveryBedAssignment.result.kind).toBe('ASSIGNED');
    expect(report.step10RetryRecoveryBedAssignment.result.attempts).toBe(3);
    expect(report.step10RetryRecoveryBedAssignment.remoteAssignmentsForPatient).toBe(1);

    expect(report.step11ExhaustedRetriesBedAssignment.result.kind).toBe('PENDING_BOX');
    expect(report.step11ExhaustedRetriesBedAssignment.result.attempts).toBe(3);
    expect(report.step11ExhaustedRetriesBedAssignment.remoteAssignmentsForPatient).toBe(0);

    // Paso 12: paciente pendiente persistido, auditado y conservado en la cola
    expect(report.step12PendingBoxVerification.persistedRecord.status).toBe(
      BedAssignmentStatus.PENDING_BOX,
    );
    expect(report.step12PendingBoxVerification.stillInWaitingQueue).toBe(true);
    expect(report.step12PendingBoxVerification.queuePosition).not.toBeNull();
    expect(report.step12PendingBoxVerification.auditAttemptEntries).toBe(3);
    expect(report.step12PendingBoxVerification.auditPendingEntries).toBe(1);

    // Paso 13: alerta de saturación al alcanzar 5 C3 efectivos y enfriamiento respetado
    expect(report.step13SaturationAlert.alertEmittedAtThreshold).toBe(true);
    expect(report.step13SaturationAlert.cooldownPreventedSecondAlert).toBe(true);
    expect(report.step13SaturationAlert.emittedAlertTimes).toEqual(['2030-05-10T12:22']);
    expect(report.step13SaturationAlert.waitingC3CountAtCooldownCheck).toBe(6);

    // Paso 14: resumen de métricas sin PII y auditoría completa
    expect(report.step14Summary.metrics.bedConnector.totalAttempts).toBe(7);
    expect(report.step14Summary.metrics.bedConnector.unavailable503Attempts).toBe(5);
    expect(report.step14Summary.metrics.saturationAlertsTotal).toBe(1);
    expect(report.step14Summary.auditTotalEntries).toBeGreaterThan(20);
    expect(JSON.stringify(report.step14Summary.metrics)).not.toContain('PAC-DEMO');
  });
});
