import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { parseAcceptanceExamples, type AcceptanceExamples } from '@vitalflow/shared';
import { OperationalRules } from '../../apps/api/src/application/alerts/operational-rules';
import { AssignBedUseCase } from '../../apps/api/src/application/beds/assign-bed.use-case';
import { BedAssignmentRecorder } from '../../apps/api/src/application/beds/bed-assignment.recorder';
import { IngestEventStreamUseCase } from '../../apps/api/src/application/events/ingest-event-stream.use-case';
import { ProcessEmergencyEventUseCase } from '../../apps/api/src/application/events/process-emergency-event.use-case';
import { GetWaitingQueueUseCase } from '../../apps/api/src/application/queue/get-waiting-queue.use-case';
import {
  compareReplay,
  goldenCasesFromAcceptanceExamples,
  type GoldenCase,
} from '../../apps/api/src/application/replay/golden-comparison';
import {
  ReplayToCutoffUseCase,
  selectUpToCutoff,
  type ReplayReport,
} from '../../apps/api/src/application/replay/replay-to-cutoff.use-case';
import { BedAssignmentStatus } from '../../apps/api/src/domain/beds/bed-assignment';
import { EscalationPolicy } from '../../apps/api/src/domain/policies/escalation-policy';
import type { TargetTimePolicy } from '../../apps/api/src/domain/policies/target-time-policy';
import type { WaitingQueue } from '../../apps/api/src/domain/queue/waiting-queue';
import type { ClinicalTime } from '../../apps/api/src/domain/value-objects/clinical-time';
import type { PatientId } from '../../apps/api/src/domain/value-objects/identifiers';
import { HttpBedAssignmentGateway } from '../../apps/api/src/infrastructure/beds/http-bed-assignment.gateway';
import { loadTargetTimePolicy } from '../../apps/api/src/infrastructure/config/target-times.loader';
import { PrismaUnitOfWork } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-unit-of-work';
import { PrismaWaitingEpisodesReader } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-waiting-episodes.reader';
import {
  createBedsSimulatorServer,
  createSilentLogger,
  type BedsSimulatorServerHandle,
  type RandomSource,
} from '../../apps/beds-simulator/src/index';
import {
  createMigratedSchema,
  describeWithDatabase,
  dropTestSchema,
  newClient,
} from '../persistence/test-database';

/**
 * Aceptación oficial integral (VF-015): CA1–CA6 del enunciado sobre el motor completo con
 * PostgreSQL real, el stream oficial local y, para CA5/CA6, el simulador de camas real (VF-009)
 * con el conector resiliente (VF-010).
 *
 * - Las expectativas se leen de `ejemplos_aceptacion.json` en tiempo de ejecución y solo se
 *   comparan (`compareReplay`): nunca son entrada del motor ni se copian al código.
 * - Los pacientes de CA5/CA6 se toman de la cola calculada por el motor, no del archivo oficial.
 * - Se omite si faltan los archivos oficiales o la base (salvo en CI, donde la base es obligatoria).
 */
const OFFICIAL_DIR =
  process.env['VITALFLOW_OFFICIAL_DATA_DIR'] ?? resolve(__dirname, '..', '..', 'data', 'official');
const EVENTS_FILE = resolve(OFFICIAL_DIR, 'eventos.jsonl');
const EXAMPLES_FILE = resolve(OFFICIAL_DIR, 'ejemplos_aceptacion.json');
const TARGETS_FILE = resolve(OFFICIAL_DIR, 'tiempos_objetivo.json');
const officialAvailable = [EVENTS_FILE, EXAMPLES_FILE, TARGETS_FILE].every((f) => existsSync(f));
const SUITE = 'Aceptación oficial CA1–CA6 (local, VF-015)';

/** Fuente aleatoria guionizada del simulador: cada `POST /asignar` consume [latencia, falla]. */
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

/** Forma estable de la cola para comparar dos lecturas del mismo almacén. */
function queueShape(queue: WaitingQueue) {
  return queue.entries.map((e) => ({
    position: e.position,
    patientId: e.patientId,
    effectiveCategory: e.effectiveCategory.value,
    escalated: e.escalated,
    reason: e.escalation?.reason ?? null,
    waitingMinutes: e.waitingMinutes,
    targetExceeded: e.targetExceeded,
  }));
}

function suite(baseUrl: () => string): void {
  let examples: AcceptanceExamples;
  let lines: string[];
  let targets: TargetTimePolicy;
  let cases: GoldenCase[];
  const schemas: string[] = [];
  const clients: PrismaClient[] = [];
  const simulators: BedsSimulatorServerHandle[] = [];

  /** Almacén vacío y recién migrado con el motor cableado sobre él. */
  async function freshStore() {
    const { schema, url } = await createMigratedSchema(baseUrl());
    schemas.push(schema);
    const client = newClient(url);
    clients.push(client);
    const unitOfWork = new PrismaUnitOfWork(client);
    const reader = new PrismaWaitingEpisodesReader(client);
    const escalationPolicy = new EscalationPolicy(targets);
    return {
      client,
      unitOfWork,
      reader,
      replay: new ReplayToCutoffUseCase({ unitOfWork, reader, targets, escalationPolicy }),
      /** Reingesta en orden de recepción con el mismo cableado del replay y reloj fijo. */
      reingest: (selected: readonly string[], at: ClinicalTime) =>
        new IngestEventStreamUseCase(
          new ProcessEmergencyEventUseCase(
            unitOfWork,
            { now: () => at },
            new OperationalRules(escalationPolicy),
          ),
        ).execute(selected),
      /** Cola persistida releída en un instante dado (sin reglas: solo lectura). */
      queueAt: (at: ClinicalTime) =>
        new GetWaitingQueueUseCase(reader, { now: () => at }, targets).execute(),
    };
  }

  /** Estado de negocio persistido: episodios (con versión), decisiones y alertas. */
  async function businessState(client: PrismaClient) {
    const [episodes, processed, alerts] = await Promise.all([
      client.patientEpisode.findMany({ orderBy: { patientId: 'asc' } }),
      client.processedEvent.findMany({ orderBy: { eventId: 'asc' } }),
      client.saturationAlert.findMany({ orderBy: { sequence: 'asc' } }),
    ]);
    return { episodes, processed, alerts };
  }

  async function startSimulator(
    options: Parameters<typeof createBedsSimulatorServer>[0],
  ): Promise<HttpBedAssignmentGateway> {
    const handle = createBedsSimulatorServer({
      logger: createSilentLogger(),
      delay: () => Promise.resolve(),
      ...options,
      config: { host: '127.0.0.1', port: 0, fastMode: true, ...options?.config },
    });
    simulators.push(handle);
    const { url } = await handle.start();
    return new HttpBedAssignmentGateway({ baseUrl: url });
  }

  function goldenCase(prefix: string): GoldenCase {
    const found = cases.find((c) => c.name.startsWith(prefix));
    if (found === undefined) {
      throw new Error(`Caso golden ausente: ${prefix}`);
    }
    return found;
  }

  /** Replay del día completo hasta su corte en un almacén nuevo. */
  async function fullDayAtCutoff() {
    const store = await freshStore();
    const golden = goldenCase('dia_completo (corte)');
    const report = await store.replay.execute(lines, golden.target);
    return { store, golden, report };
  }

  function headOf(report: ReplayReport): PatientId {
    const head = report.queue.entries[0];
    if (head === undefined) {
      throw new Error('La cola del corte está vacía: CA5/CA6 necesitan un paciente en espera');
    }
    return head.patientId;
  }

  beforeAll(() => {
    const parsed = parseAcceptanceExamples(JSON.parse(readFileSync(EXAMPLES_FILE, 'utf8')));
    if (!parsed.ok) {
      throw new Error('ejemplos_aceptacion.json no cumple la forma esperada');
    }
    examples = parsed.value;
    lines = readFileSync(EVENTS_FILE, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim() !== '');
    targets = loadTargetTimePolicy(TARGETS_FILE);
    cases = goldenCasesFromAcceptanceExamples(examples);
  });

  afterEach(async () => {
    while (simulators.length > 0) {
      await simulators.pop()?.close();
    }
  });

  afterAll(async () => {
    await Promise.all(clients.map((c) => c.$disconnect()));
    for (const schema of schemas) {
      await dropTestSchema(baseUrl(), schema);
    }
  });

  it('CA1 + CA2: orden, categoría efectiva, escalamiento y motivo al corte de criterios 1 y 2 (EJ1)', async () => {
    const store = await freshStore();
    const golden = goldenCase('criterios_1_y_2');
    const report = await store.replay.execute(lines, golden.target);

    expect(compareReplay(report, golden.expectation)).toEqual([]);
    expect(report.ingestion.aborted).toBeNull();
    // CA2: todo paciente esperado como escalado lleva motivo y evidencia registrada en el episodio.
    const expectedEscalated = examples.criterios_1_y_2.cola_esperada.filter((i) => i.escalada);
    expect(expectedEscalated.length).toBeGreaterThan(0);
    for (const item of expectedEscalated) {
      const entry = report.queue.entries.find((e) => e.patientId === item.paciente_id);
      expect(entry?.escalated).toBe(true);
      expect(entry?.escalation?.reason).toEqual(expect.any(String));
      const persisted = await store.client.patientEpisode.findUniqueOrThrow({
        where: { patientId: item.paciente_id },
      });
      expect(persisted.escalationReason).toBe(entry?.escalation?.reason);
      expect(persisted.escalationToCategory).toBe(item.categoria_efectiva);
    }
  }, 300_000);

  it('CA3 + CA4: conteos, duplicados y rechazos al corte; la cola completa coincide (EJ2–EJ5)', async () => {
    const { report, golden } = await fullDayAtCutoff();

    expect(compareReplay(report, golden.expectation)).toEqual([]);
    expect(report.ingestion.aborted).toBeNull();
    expect(report.ingestion.conflicts).toBe(0);
    // CA4: los rechazos oficiales son de estado (p. ej. alta antes del triage), no estructurales.
    expect(report.ingestion.rejectedStructural).toBe(0);
    expect(report.ingestion.rejectedState).toBe(examples.dia_completo.rechazados.length);
  }, 300_000);

  it('CA3: reprocesar el mismo tramo equivale a procesarlo una vez (estado de negocio intacto)', async () => {
    const { store, golden, report } = await fullDayAtCutoff();
    if (golden.target.cutoff === 'END_OF_STREAM') {
      throw new Error('El caso del día completo debe tener corte');
    }
    const before = await businessState(store.client);

    const again = await store.reingest(
      selectUpToCutoff(lines, golden.target.cutoff),
      report.evaluatedAt,
    );

    expect(again.accepted).toBe(0);
    expect(again.rejectedState).toBe(0);
    expect(again.duplicates).toBe(report.ingestion.received);
    expect(await businessState(store.client)).toEqual(before);
    expect(queueShape(await store.queueAt(report.evaluatedAt))).toEqual(queueShape(report.queue));
  }, 300_000);

  it('CA4: cada rechazo queda registrado con código y una auditoría EVENT_REJECTED', async () => {
    const { store } = await fullDayAtCutoff();
    const rejected = await store.client.processedEvent.findMany({
      where: { outcome: 'REJECTED' },
      orderBy: { eventId: 'asc' },
    });

    expect(rejected.map((r) => r.eventId).sort()).toEqual(
      [...examples.dia_completo.rechazados].sort(),
    );
    for (const row of rejected) {
      expect(row.rejectionCode).toEqual(expect.any(String));
      const audit = await store.client.auditEntry.findMany({
        where: { eventId: row.eventId, kind: 'EVENT_REJECTED' },
      });
      expect(audit).toHaveLength(1);
    }
  }, 300_000);

  it('R7 / EJ6: alertas de saturación del día completo', async () => {
    const store = await freshStore();
    const golden = goldenCase('dia_completo (alertas)');
    const report = await store.replay.execute(lines, golden.target);

    expect(compareReplay(report, golden.expectation)).toEqual([]);
    expect(report.ingestion.aborted).toBeNull();
  }, 300_000);

  it('CA5: falla, falla, éxito ⇒ una sola asignación para el primero de la cola, sin alterar la cola', async () => {
    const { store, report } = await fullDayAtCutoff();
    const patient = headOf(report);
    // Cada llamada consume [latencia, falla]: 0.05 < tasa ⇒ 503; 0.9 ≥ tasa ⇒ 200.
    const gateway = await startSimulator({ random: scriptedRandom([0, 0.05, 0, 0.05, 0, 0.9]) });
    const assign = new AssignBedUseCase(
      gateway,
      undefined,
      new BedAssignmentRecorder(store.unitOfWork, { now: () => report.evaluatedAt }),
    );

    const result = await assign.execute(patient);
    expect(result.kind).toBe('ASSIGNED');
    expect(result.attempts).toBe(3);
    if (result.kind !== 'ASSIGNED') {
      return;
    }
    expect(await gateway.listAssignments()).toEqual([{ patientId: patient, box: result.box }]);

    // Repetir la solicitud con la misma clave no crea una segunda asignación.
    const repeated = await assign.execute(patient);
    expect(repeated).toMatchObject({ kind: 'ASSIGNED', box: result.box });
    expect(await gateway.listAssignments()).toHaveLength(1);

    // Registro persistente (VF-021): asignado con el box remoto; éxito auditado en cada ejecución.
    expect(
      await store.client.bedAssignment.findUniqueOrThrow({ where: { patientId: patient } }),
    ).toMatchObject({ status: 'ASSIGNED', box: result.box, lastFailure: null });
    expect(
      await store.client.auditEntry.count({
        where: { patientId: patient, kind: 'BED_ASSIGNMENT_SUCCEEDED' },
      }),
    ).toBe(2);

    // La asignación remota no muta el estado clínico: el box clínico llega con `inicio_atencion`.
    expect(queueShape(await store.queueAt(report.evaluatedAt))).toEqual(queueShape(report.queue));
  }, 300_000);

  it('CA6 / R6: sistema de camas caído ⇒ PENDING_BOX registrado y el paciente sigue en la cola en la misma posición', async () => {
    const { store, report } = await fullDayAtCutoff();
    const patient = headOf(report);
    const before = await businessState(store.client);
    const gateway = await startSimulator({
      config: { failureRate: 1, minLatencyMs: 0, maxLatencyMs: 0 },
    });

    const result = await new AssignBedUseCase(
      gateway,
      undefined,
      new BedAssignmentRecorder(store.unitOfWork, { now: () => report.evaluatedAt }),
    ).execute(patient);

    expect(result).toMatchObject({
      kind: 'PENDING_BOX',
      status: BedAssignmentStatus.PENDING_BOX,
      attempts: 3,
      lastAttempt: { kind: 'UNAVAILABLE', httpStatus: 503 },
    });
    expect(await gateway.listAssignments()).toEqual([]);
    expect(await businessState(store.client)).toEqual(before);
    const queue = queueShape(await store.queueAt(report.evaluatedAt));
    expect(queue).toEqual(queueShape(report.queue));
    expect(queue[0]?.patientId).toBe(patient);
    const episode = await store.client.patientEpisode.findUniqueOrThrow({
      where: { patientId: patient },
    });
    expect(episode.status).toBe('WAITING_CARE');
    expect(episode.careBox).toBeNull();

    // R6 «falla registrada» (VF-021): pendiente de box persistido y cada intento auditado.
    expect(
      await store.client.bedAssignment.findUniqueOrThrow({ where: { patientId: patient } }),
    ).toMatchObject({
      status: 'PENDING_BOX',
      box: null,
      attempts: 3,
      lastFailure: 'UNAVAILABLE',
      updatedAt: new Date(`${report.evaluatedAt.toString()}:00.000Z`),
    });
    const bedAudit = await store.client.auditEntry.findMany({
      where: { patientId: patient, kind: { startsWith: 'BED_ASSIGNMENT_' } },
      orderBy: { sequence: 'asc' },
    });
    expect(bedAudit.map((e) => e.kind)).toEqual([
      'BED_ASSIGNMENT_ATTEMPTED',
      'BED_ASSIGNMENT_ATTEMPTED',
      'BED_ASSIGNMENT_ATTEMPTED',
      'BED_ASSIGNMENT_PENDING',
    ]);
  }, 300_000);
}

if (officialAvailable) {
  describeWithDatabase(SUITE, suite);
} else {
  describe.skip(SUITE, () => suite(() => ''));
}
