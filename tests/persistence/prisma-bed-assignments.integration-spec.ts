import type { PrismaClient } from '@prisma/client';
import { AuditTrailQueries } from '../../apps/api/src/application/audit/audit-trail.queries';
import { AssignBedUseCase } from '../../apps/api/src/application/beds/assign-bed.use-case';
import { BedAssignmentRecorder } from '../../apps/api/src/application/beds/bed-assignment.recorder';
import { ReconcileBedAssignmentsUseCase } from '../../apps/api/src/application/beds/reconcile-bed-assignments.use-case';
import type {
  BedAssignmentAttempt,
  BedAssignmentGateway,
  RemoteBedAssignment,
} from '../../apps/api/src/application/ports/bed-assignment.gateway.port';
import { RetryingUnitOfWork } from '../../apps/api/src/application/transactions/retrying-unit-of-work';
import {
  BedAssignmentStatus,
  bedAssignmentKeyFor,
} from '../../apps/api/src/domain/beds/bed-assignment';
import { ClinicalTime } from '../../apps/api/src/domain/value-objects/clinical-time';
import { boxId, patientId } from '../../apps/api/src/domain/value-objects/identifiers';
import { HttpBedAssignmentGateway } from '../../apps/api/src/infrastructure/beds/http-bed-assignment.gateway';
import { ManualClock } from '../../apps/api/src/infrastructure/clock/manual-clock';
import { ConcurrentBedAssignmentModificationError } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-bed-assignment.store';
import { PrismaAuditTrailReader } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-audit-trail.reader';
import { PrismaUnitOfWork } from '../../apps/api/src/infrastructure/persistence/prisma/prisma-unit-of-work';
import { isTransientPersistenceFailure } from '../../apps/api/src/infrastructure/persistence/prisma/transient-failure';
import {
  createBedsSimulatorServer,
  createSilentLogger,
  type BedsSimulatorServerHandle,
} from '../../apps/beds-simulator/src/index';
import {
  createMigratedSchema,
  describeWithDatabase,
  dropTestSchema,
  newClient,
} from './test-database';

class ScriptedGateway implements BedAssignmentGateway {
  private readonly script: BedAssignmentAttempt[];

  constructor(script: BedAssignmentAttempt[]) {
    this.script = [...script];
  }

  requestAssignment(): Promise<BedAssignmentAttempt> {
    const next = this.script.shift();
    return next === undefined ? Promise.reject(new Error('sin guion')) : Promise.resolve(next);
  }

  listAssignments(): Promise<readonly RemoteBedAssignment[]> {
    return Promise.resolve([]);
  }
}

interface Deferred {
  readonly promise: Promise<void>;
  resolve(): void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const at = ClinicalTime.parse('2030-01-15T11:05');
const unavailable: BedAssignmentAttempt = { kind: 'UNAVAILABLE', httpStatus: 503 };

/**
 * Persistencia y auditoría de la asignación de box sobre PostgreSQL real (VF-021, R6, Q37):
 * estado `bed_assignments`, auditoría `BED_ASSIGNMENT_*`, concurrencia optimista, restricciones y
 * reconciliación con `GET /estado` del simulador real. Solo pacientes sintéticos `PAC-T###`.
 */
describeWithDatabase('Registro de asignación de box en PostgreSQL (VF-021)', (baseUrl) => {
  const schemas: string[] = [];
  const clients: PrismaClient[] = [];
  const simulators: BedsSimulatorServerHandle[] = [];

  async function store() {
    const { schema, url } = await createMigratedSchema(baseUrl());
    schemas.push(schema);
    const client = newClient(url);
    clients.push(client);
    return { client, uow: new PrismaUnitOfWork(client) };
  }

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

  it('PENDING_BOX persistido con auditoría por intento, explicable desde la bitácora', async () => {
    const { client, uow } = await store();
    const patient = patientId('PAC-T601');
    const recorder = new BedAssignmentRecorder(uow, new ManualClock(at));
    await new AssignBedUseCase(
      new ScriptedGateway([unavailable, { kind: 'TIMEOUT' }, unavailable]),
      undefined,
      recorder,
    ).execute(patient);

    expect(await client.bedAssignment.findUniqueOrThrow({ where: { patientId: patient } })).toEqual(
      {
        patientId: patient,
        status: 'PENDING_BOX',
        idempotencyKey: bedAssignmentKeyFor(patient),
        box: null,
        attempts: 3,
        lastFailure: 'UNAVAILABLE',
        source: 'CONNECTOR',
        updatedAt: new Date('2030-01-15T11:05:00.000Z'),
        version: 1,
      },
    );
    // Ortogonal al episodio clínico: no crea ni toca episodios.
    expect(await client.patientEpisode.count()).toBe(0);

    const explanation = await new AuditTrailQueries(
      new PrismaAuditTrailReader(client),
    ).explainPatient(patient);
    expect(explanation.timeline.map((line) => line.kind)).toEqual([
      'BED_ASSIGNMENT_ATTEMPTED',
      'BED_ASSIGNMENT_ATTEMPTED',
      'BED_ASSIGNMENT_ATTEMPTED',
      'BED_ASSIGNMENT_PENDING',
    ]);
    expect(explanation.timeline.at(-1)?.reason).toMatch(/pendiente de box y sigue en la cola/);
    const rows = await client.auditEntry.findMany({ where: { patientId: patient } });
    expect(JSON.stringify(rows.map((r) => r.details))).not.toMatch(/nombre|rut/i);
  });

  it('al asignarse más tarde, el registro pasa a ASSIGNED con nueva versión', async () => {
    const { client, uow } = await store();
    const patient = patientId('PAC-T602');
    const clock = new ManualClock(at);
    const recorder = new BedAssignmentRecorder(uow, clock);
    const assign = new AssignBedUseCase(
      new ScriptedGateway([
        unavailable,
        unavailable,
        unavailable,
        { kind: 'ASSIGNED', box: boxId('BOX-2') },
      ]),
      undefined,
      recorder,
    );
    await assign.execute(patient);
    clock.advanceMinutes(15);
    await assign.execute(patient);

    expect(
      await client.bedAssignment.findUniqueOrThrow({ where: { patientId: patient } }),
    ).toMatchObject({
      status: 'ASSIGNED',
      box: 'BOX-2',
      lastFailure: null,
      attempts: 1,
      updatedAt: new Date('2030-01-15T11:20:00.000Z'),
      version: 2,
    });
  });

  it('una escritura con versión vencida falla sin sobrescribir; con reintentos converge', async () => {
    const { client, uow } = await store();
    const patient = patientId('PAC-T603');
    const clock = new ManualClock(at);
    await new BedAssignmentRecorder(uow, clock).record(patient, [unavailable]);

    // A lee la versión 1 y espera; B confirma una asignación; A intenta escribir sobre la versión 1.
    const aRead = deferred();
    const bDone = deferred();
    const stale = uow.run(async (ports) => {
      const record = await ports.bedAssignments.findByPatientId(patient);
      aRead.resolve();
      await bDone.promise;
      if (record === null) {
        throw new Error('registro ausente');
      }
      await ports.bedAssignments.save({ ...record, attempts: 2 });
    });
    await aRead.promise;
    await new BedAssignmentRecorder(uow, clock).record(patient, [
      { kind: 'ASSIGNED', box: boxId('BOX-3') },
    ]);
    bDone.resolve();
    await expect(stale).rejects.toThrow(ConcurrentBedAssignmentModificationError);
    expect(
      await client.bedAssignment.findUniqueOrThrow({ where: { patientId: patient } }),
    ).toMatchObject({
      status: 'ASSIGNED',
      box: 'BOX-3',
      version: 2,
    });

    // Con `RetryingUnitOfWork`, ejecuciones concurrentes fallida y exitosa terminan en ASSIGNED.
    const other = patientId('PAC-T604');
    const retrying = new RetryingUnitOfWork(uow, isTransientPersistenceFailure, {
      sleep: () => Promise.resolve(),
    });
    await Promise.all([
      new BedAssignmentRecorder(retrying, clock).record(other, [
        unavailable,
        unavailable,
        unavailable,
      ]),
      new BedAssignmentRecorder(retrying, clock).record(other, [
        { kind: 'ASSIGNED', box: boxId('BOX-4') },
      ]),
    ]);
    expect(
      await client.bedAssignment.findUniqueOrThrow({ where: { patientId: other } }),
    ).toMatchObject({
      status: 'ASSIGNED',
      box: 'BOX-4',
    });
    expect(
      await client.auditEntry.count({
        where: {
          patientId: other,
          kind: { in: ['BED_ASSIGNMENT_PENDING', 'BED_ASSIGNMENT_SUCCEEDED'] },
        },
      }),
    ).toBe(2);
  });

  it('la base rechaza registros incoherentes (asignado sin box, pendiente sin causa)', async () => {
    const { client } = await store();
    await expect(
      client.$executeRaw`
        INSERT INTO bed_assignments (patient_id, status, idempotency_key, attempts, source, updated_at)
        VALUES ('PAC-T605', 'ASSIGNED', 'asignacion-PAC-T605', 1, 'CONNECTOR', '2030-01-15 11:05')`,
    ).rejects.toThrow(/bed_assignments_status_check/);
    await expect(
      client.$executeRaw`
        INSERT INTO bed_assignments (patient_id, status, idempotency_key, attempts, source, updated_at)
        VALUES ('PAC-T606', 'PENDING_BOX', 'asignacion-PAC-T606', 3, 'CONNECTOR', '2030-01-15 11:05')`,
    ).rejects.toThrow(/bed_assignments_status_check/);
  });

  it('reconciliación con GET /estado del simulador real: un pendiente con asignación remota pasa a ASSIGNED', async () => {
    const { client, uow } = await store();
    const patient = patientId('PAC-T607');
    const clock = new ManualClock(at);
    const handle = createBedsSimulatorServer({
      logger: createSilentLogger(),
      delay: () => Promise.resolve(),
      config: {
        host: '127.0.0.1',
        port: 0,
        fastMode: true,
        failureRate: 0,
        minLatencyMs: 0,
        maxLatencyMs: 0,
      },
    });
    simulators.push(handle);
    const gateway = new HttpBedAssignmentGateway({ baseUrl: (await handle.start()).url });

    // El conector registró PENDING_BOX (p. ej. timeouts) mientras el sistema de camas sí asignó.
    await new BedAssignmentRecorder(uow, clock).record(patient, [
      { kind: 'TIMEOUT' },
      { kind: 'TIMEOUT' },
      { kind: 'TIMEOUT' },
    ]);
    const remote = await gateway.requestAssignment(patient, bedAssignmentKeyFor(patient), 3_000);
    expect(remote.kind).toBe('ASSIGNED');
    if (remote.kind !== 'ASSIGNED') {
      return;
    }

    clock.advanceMinutes(5);
    const reconciled = await new ReconcileBedAssignmentsUseCase(gateway, uow, clock).execute();

    expect(reconciled).toEqual([{ patientId: patient, box: remote.box }]);
    expect(
      await client.bedAssignment.findUniqueOrThrow({ where: { patientId: patient } }),
    ).toMatchObject({
      status: BedAssignmentStatus.ASSIGNED,
      box: remote.box,
      source: 'RECONCILIATION',
      attempts: 3,
      version: 2,
    });
    const last = await client.auditEntry.findFirstOrThrow({
      where: { patientId: patient },
      orderBy: { sequence: 'desc' },
    });
    expect(last).toMatchObject({
      kind: 'BED_ASSIGNMENT_SUCCEEDED',
      details: { source: 'RECONCILIATION', box: remote.box },
    });
  });
});
