import type { TargetTimesConfig } from '@vitalflow/shared';
import { OperationalRules } from '../../apps/api/src/application/alerts/operational-rules';
import { AssignBedUseCase } from '../../apps/api/src/application/beds/assign-bed.use-case';
import { ProcessEmergencyEventUseCase } from '../../apps/api/src/application/events/process-emergency-event.use-case';
import { ObservableBedAssignmentGateway } from '../../apps/api/src/application/observability/observable-bed-assignment.gateway';
import { InMemoryOperationalMetricsCollector } from '../../apps/api/src/application/observability/operational-metrics.collector';
import { GetWaitingQueueUseCase } from '../../apps/api/src/application/queue/get-waiting-queue.use-case';
import { EscalationPolicy } from '../../apps/api/src/domain/policies/escalation-policy';
import { TargetTimePolicy } from '../../apps/api/src/domain/policies/target-time-policy';
import {
  at,
  syntheticRecord as rec,
} from '../../apps/api/src/domain/testing/synthetic-events.fixture';
import { ClinicalTime } from '../../apps/api/src/domain/value-objects/clinical-time';
import { patientId } from '../../apps/api/src/domain/value-objects/identifiers';
import { HttpBedAssignmentGateway } from '../../apps/api/src/infrastructure/beds/http-bed-assignment.gateway';
import { ManualClock } from '../../apps/api/src/infrastructure/clock/manual-clock';
import {
  CompositeMetricsSink,
  StructuredLoggerMetricsSink,
} from '../../apps/api/src/infrastructure/observability/structured-logger-metrics.sink';
import { InMemoryUnitOfWork } from '../../apps/api/src/infrastructure/persistence/in-memory/in-memory-unit-of-work';
import { InMemoryWaitingEpisodesReader } from '../../apps/api/src/infrastructure/persistence/in-memory/in-memory-waiting-episodes.reader';
import {
  createBedsSimulatorServer,
  createSilentLogger,
  type BedsSimulatorServerHandle,
  type RandomSource,
} from '../../apps/beds-simulator/src/index';

const targets = TargetTimePolicy.fromConfig({
  unidad: 'minutos',
  objetivo: { C1: 0, C2: 15, C3: 45, C4: 90, C5: 180 },
} as TargetTimesConfig);

function scriptedRandom(values: readonly number[]): RandomSource {
  let index = 0;
  return {
    next(): number {
      const value = values[index];
      index += 1;
      return value ?? 0.9;
    },
  };
}

/**
 * Integración de observabilidad y métricas operacionales libres de PII (VF-014).
 * Verifica emisión estructurada de profundidad de cola, brechas de SLA, escalamientos,
 * alertas de saturación y tasa de 503 del conector contra el simulador real.
 */
describe('Métricas operacionales estructuradas sin PII (VF-014)', () => {
  const handles: BedsSimulatorServerHandle[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      const handle = handles.pop();
      if (handle !== undefined) {
        await handle.close();
      }
    }
  });

  it('emite profundidad de cola, brechas de SLA, escalamientos y alertas de saturación sin PII', async () => {
    const logged: Array<Readonly<Record<string, unknown>>> = [];
    const collector = new InMemoryOperationalMetricsCollector();
    const sink = new CompositeMetricsSink([
      collector,
      new StructuredLoggerMetricsSink({
        info(bindings) {
          logged.push(bindings);
        },
      }),
    ]);

    const uow = new InMemoryUnitOfWork();
    const clock = new ManualClock(ClinicalTime.parse(at('07:00')));
    const rules = new OperationalRules(new EscalationPolicy(targets));
    const engine = new ProcessEmergencyEventUseCase(uow, clock, rules, sink);

    // 4 pacientes C3 + 1 paciente C4 que escala a C3 a las 10:05 ⇒ 5 C3 efectivas ⇒ alerta de saturación.
    const events = [
      rec.llegada('PAC-T101', '07:00'),
      rec.triage('PAC-T101', '07:00', 4), // >180 min a las 10:05 ⇒ escala C4→C3
      rec.llegada('PAC-T102', '09:00'),
      rec.triage('PAC-T102', '09:00', 3), // 65 min > 45 ⇒ brecha SLA
      rec.llegada('PAC-T103', '09:30'),
      rec.triage('PAC-T103', '09:30', 3),
      rec.llegada('PAC-T104', '09:40'),
      rec.triage('PAC-T104', '09:40', 3),
      rec.llegada('PAC-T105', '10:05'),
      rec.triage('PAC-T105', '10:05', 3),
    ];

    for (const record of events) {
      clock.advanceTo(ClinicalTime.parse(record.fecha_hora));
      await engine.processRecord(record);
    }

    // Incluir un duplicado y un rechazo estructural para verificar contadores de resultados.
    await engine.processRecord(events[0]);
    await engine.processLine('{"event_id":"EV-MALO"');

    const queueUseCase = new GetWaitingQueueUseCase(
      new InMemoryWaitingEpisodesReader(uow),
      clock,
      targets,
      sink,
    );
    await queueUseCase.execute();

    const snap = collector.snapshot();
    expect(snap.saturationAlertsTotal).toBe(1);
    expect(snap.escalationsAppliedTotal).toBe(1);
    expect(snap.eventsByOutcome).toEqual({
      ACCEPTED: 10,
      DUPLICATE: 1,
      CONFLICT: 0,
      REJECTED_STATE: 0,
      REJECTED_STRUCTURAL: 1,
    });
    expect(snap.latestQueueDepth).toEqual({
      kind: 'QUEUE_DEPTH',
      evaluatedAt: at('10:05'),
      totalWaiting: 5,
      byCategory: { C1: 0, C2: 0, C3: 5, C4: 0, C5: 0 },
      escalatedCount: 1,
      slaBreachCount: 2,
      slaBreachByCategory: { C1: 0, C2: 0, C3: 1, C4: 1, C5: 0 },
      maxWaitingMinutes: 185,
      maxBreachMinutes: 95,
    });

    // Garantía estricta de ausencia de PII en toda salida emitida.
    const serializedLogs = JSON.stringify(logged);
    expect(serializedLogs).not.toContain('PAC-');
    expect(serializedLogs).not.toContain('EV-');
    expect(logged.every((entry) => entry['event'] === 'vitalflow.metric')).toBe(true);
  });

  it('mide tasa exacta de 503 y resultados del conector HTTP contra el simulador real sin PII', async () => {
    // 5 llamadas HTTP totales:
    // PAC-T201: 503, 503, 200 (ASSIGNED en 3 intentos)
    // PAC-T202: 200 (ASSIGNED en 1 intento)
    // PAC-T203: 503, 503, 503 (PENDING_BOX en 3 intentos)
    // Total: 7 intentos, 5 respuestas 503 ⇒ rate503 = 5/7.
    const handle = createBedsSimulatorServer({
      logger: createSilentLogger(),
      config: { host: '127.0.0.1', port: 0, fastMode: true },
      random: scriptedRandom([
        0,
        0.05,
        0,
        0.05,
        0,
        0.9, // PAC-T201: 503, 503, 200
        0,
        0.9, // PAC-T202: 200
        0,
        0.05,
        0,
        0.05,
        0,
        0.05, // PAC-T203: 503, 503, 503
      ]),
      delay: () => Promise.resolve(),
    });
    handles.push(handle);
    const { url } = await handle.start();

    const logged: Array<Readonly<Record<string, unknown>>> = [];
    const collector = new InMemoryOperationalMetricsCollector();
    const sink = new CompositeMetricsSink([
      collector,
      new StructuredLoggerMetricsSink({
        info(bindings) {
          logged.push(bindings);
        },
      }),
    ]);

    const gateway = new ObservableBedAssignmentGateway(
      new HttpBedAssignmentGateway({ baseUrl: url }),
      sink,
    );
    const useCase = new AssignBedUseCase(gateway, sink);

    expect((await useCase.execute(patientId('PAC-T201'))).kind).toBe('ASSIGNED');
    expect((await useCase.execute(patientId('PAC-T202'))).kind).toBe('ASSIGNED');
    expect((await useCase.execute(patientId('PAC-T203'))).kind).toBe('PENDING_BOX');

    const { bedConnector } = collector.snapshot();
    expect(bedConnector.totalAttempts).toBe(7);
    expect(bedConnector.unavailable503Attempts).toBe(5);
    expect(bedConnector.assignedAttempts).toBe(2);
    expect(bedConnector.timeoutAttempts).toBe(0);
    expect(bedConnector.transportErrorAttempts).toBe(0);
    expect(bedConnector.rate503).toBeCloseTo(5 / 7, 6);
    expect(bedConnector.assignedResults).toBe(2);
    expect(bedConnector.pendingBoxResults).toBe(1);

    const serializedLogs = JSON.stringify(logged);
    expect(serializedLogs).not.toContain('PAC-');
    expect(serializedLogs).not.toContain('BOX-');
  });

  it('no emite métricas fantasma cuando una unidad de trabajo falla y hace rollback', async () => {
    const collector = new InMemoryOperationalMetricsCollector();
    const clock = new ManualClock(ClinicalTime.parse(at('08:00')));
    const failingUow = {
      run: () => Promise.reject(new Error('fallo transitorio de persistencia')),
    };
    const engine = new ProcessEmergencyEventUseCase(failingUow, clock, null, collector);

    await expect(engine.processRecord(rec.llegada('PAC-T301', '08:00'))).rejects.toThrow(
      'fallo transitorio',
    );
    expect(collector.events()).toEqual([]);
  });
});
