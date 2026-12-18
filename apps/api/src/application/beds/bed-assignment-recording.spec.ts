import { BedAssignmentStatus, bedAssignmentKeyFor } from '../../domain/beds/bed-assignment';
import { ClinicalTime } from '../../domain/value-objects/clinical-time';
import { boxId, patientId, type PatientId } from '../../domain/value-objects/identifiers';
import { ManualClock } from '../../infrastructure/clock/manual-clock';
import { InMemoryUnitOfWork } from '../../infrastructure/persistence/in-memory/in-memory-unit-of-work';
import type {
  BedAssignmentAttempt,
  BedAssignmentGateway,
  RemoteBedAssignment,
} from '../ports/bed-assignment.gateway.port';
import type { TransactionalPorts, UnitOfWork } from '../ports/unit-of-work.port';
import { AssignBedUseCase } from './assign-bed.use-case';
import { BedAssignmentRecorder } from './bed-assignment.recorder';
import { ReconcileBedAssignmentsUseCase } from './reconcile-bed-assignments.use-case';

class ScriptedGateway implements BedAssignmentGateway {
  private readonly script: BedAssignmentAttempt[];

  constructor(
    script: BedAssignmentAttempt[],
    private readonly remote: RemoteBedAssignment[] = [],
  ) {
    this.script = [...script];
  }

  requestAssignment(): Promise<BedAssignmentAttempt> {
    const next = this.script.shift();
    if (next === undefined) {
      throw new Error('ScriptedGateway: sin más respuestas.');
    }
    return Promise.resolve(next);
  }

  listAssignments(): Promise<readonly RemoteBedAssignment[]> {
    return Promise.resolve(this.remote);
  }
}

const at = ClinicalTime.parse('2030-01-15T11:05');
const patient = patientId('PAC-T401');
const unavailable: BedAssignmentAttempt = { kind: 'UNAVAILABLE', httpStatus: 503 };

function setup(script: BedAssignmentAttempt[], remote: RemoteBedAssignment[] = []) {
  const uow = new InMemoryUnitOfWork();
  const clock = new ManualClock(at);
  const gateway = new ScriptedGateway(script, remote);
  const recorder = new BedAssignmentRecorder(uow, clock);
  return {
    uow,
    clock,
    assign: new AssignBedUseCase(gateway, undefined, recorder),
    reconcile: new ReconcileBedAssignmentsUseCase(gateway, uow, clock),
  };
}

function bedAudit(uow: InMemoryUnitOfWork, who: PatientId = patient) {
  return uow.state.audit
    .filter((e) => e.patientId === who && e.kind.startsWith('BED_ASSIGNMENT_'))
    .map((e) => ({ kind: e.kind, details: e.details }));
}

describe('Registro de fallas y asignaciones de box (VF-021, R6)', () => {
  it('reintentos agotados ⇒ PENDING_BOX persistido y cada intento auditado sin tocar el episodio', async () => {
    const { uow, assign } = setup([unavailable, { kind: 'TIMEOUT' }, unavailable]);

    const result = await assign.execute(patient);

    expect(result.kind).toBe('PENDING_BOX');
    expect(uow.state.bedAssignments.get(patient)).toEqual({
      patientId: patient,
      idempotencyKey: bedAssignmentKeyFor(patient),
      attempts: 3,
      source: 'CONNECTOR',
      updatedAt: at,
      status: BedAssignmentStatus.PENDING_BOX,
      box: null,
      lastFailure: 'UNAVAILABLE',
    });
    const key = bedAssignmentKeyFor(patient);
    expect(bedAudit(uow)).toEqual([
      {
        kind: 'BED_ASSIGNMENT_ATTEMPTED',
        details: { attempt: 1, outcome: 'UNAVAILABLE', httpStatus: 503, idempotencyKey: key },
      },
      {
        kind: 'BED_ASSIGNMENT_ATTEMPTED',
        details: { attempt: 2, outcome: 'TIMEOUT', httpStatus: null, idempotencyKey: key },
      },
      {
        kind: 'BED_ASSIGNMENT_ATTEMPTED',
        details: { attempt: 3, outcome: 'UNAVAILABLE', httpStatus: 503, idempotencyKey: key },
      },
      {
        kind: 'BED_ASSIGNMENT_PENDING',
        details: {
          attempts: 3,
          lastFailure: 'UNAVAILABLE',
          recordedStatus: 'PENDING_BOX',
          idempotencyKey: key,
        },
      },
    ]);
    expect(uow.state.audit.find((e) => e.kind === 'BED_ASSIGNMENT_PENDING')?.reason).toMatch(
      /pendiente de box y sigue en la cola/,
    );
    expect(uow.state.episodes.size).toBe(0);
  });

  it('una falla no reintentable queda registrada en un solo intento', async () => {
    const { uow, assign } = setup([{ kind: 'TRANSPORT_ERROR', message: 'conexión rechazada' }]);

    expect((await assign.execute(patient)).attempts).toBe(1);
    expect(uow.state.bedAssignments.get(patient)?.lastFailure).toBe('TRANSPORT_ERROR');
    expect(bedAudit(uow).map((e) => e.kind)).toEqual([
      'BED_ASSIGNMENT_ATTEMPTED',
      'BED_ASSIGNMENT_PENDING',
    ]);
  });

  it('falla, falla, éxito ⇒ ASSIGNED persistido con el box y auditoría de éxito', async () => {
    const { uow, assign } = setup([
      unavailable,
      unavailable,
      { kind: 'ASSIGNED', box: boxId('BOX-3') },
    ]);

    await assign.execute(patient);

    expect(uow.state.bedAssignments.get(patient)).toMatchObject({
      status: BedAssignmentStatus.ASSIGNED,
      box: boxId('BOX-3'),
      attempts: 3,
      lastFailure: null,
    });
    expect(bedAudit(uow).at(-1)).toEqual({
      kind: 'BED_ASSIGNMENT_SUCCEEDED',
      details: {
        box: 'BOX-3',
        attempts: 3,
        source: 'CONNECTOR',
        idempotencyKey: bedAssignmentKeyFor(patient),
      },
    });
  });

  it('un pendiente se resuelve al reintentar más tarde con la misma clave', async () => {
    const { uow, clock, assign } = setup([
      unavailable,
      unavailable,
      unavailable,
      { kind: 'ASSIGNED', box: boxId('BOX-5') },
    ]);
    await assign.execute(patient);
    clock.advanceMinutes(10);
    await assign.execute(patient);

    expect(uow.state.bedAssignments.get(patient)).toMatchObject({
      status: BedAssignmentStatus.ASSIGNED,
      box: boxId('BOX-5'),
      attempts: 1,
      updatedAt: clock.now(),
    });
  });

  it('una falla posterior conserva la asignación confirmada y la falla queda auditada', async () => {
    const { uow, assign } = setup([
      { kind: 'ASSIGNED', box: boxId('BOX-6') },
      unavailable,
      unavailable,
      unavailable,
    ]);
    await assign.execute(patient);
    const assigned = uow.state.bedAssignments.get(patient);
    await assign.execute(patient);

    expect(uow.state.bedAssignments.get(patient)).toBe(assigned);
    const pending = uow.state.audit.filter((e) => e.kind === 'BED_ASSIGNMENT_PENDING');
    expect(pending).toHaveLength(1);
    expect(pending[0]?.details['recordedStatus']).toBe('ASSIGNED');
    expect(pending[0]?.reason).toMatch(/ya tenía el box BOX-6/);
  });

  it('sin registrador, el conector no persiste nada (compatibilidad VF-010)', async () => {
    const uow = new InMemoryUnitOfWork();
    const result = await new AssignBedUseCase(
      new ScriptedGateway([unavailable, unavailable, unavailable]),
    ).execute(patient);
    expect(result.kind).toBe('PENDING_BOX');
    expect(uow.state.bedAssignments.size).toBe(0);
  });

  it('si el registro falla, el error se propaga y no queda nada confirmado', async () => {
    const failing: UnitOfWork = {
      run: <T>(work: (ports: TransactionalPorts) => Promise<T>) => {
        void work;
        return Promise.reject(new Error('base no disponible'));
      },
    };
    const recorder = new BedAssignmentRecorder(failing, new ManualClock(at));
    const assign = new AssignBedUseCase(
      new ScriptedGateway([{ kind: 'ASSIGNED', box: boxId('BOX-1') }]),
      undefined,
      recorder,
    );
    await expect(assign.execute(patient)).rejects.toThrow('base no disponible');
  });

  it('no se registra una ejecución sin intentos', async () => {
    const recorder = new BedAssignmentRecorder(new InMemoryUnitOfWork(), new ManualClock(at));
    expect(() => recorder.record(patient, [])).toThrow(RangeError);
  });

  it('la reconciliación con GET /estado resuelve solo los pendientes que el sistema de camas asignó', async () => {
    const other = patientId('PAC-T402');
    const unknown = patientId('PAC-T499');
    const { uow, clock, assign, reconcile } = setup(
      [unavailable, unavailable, unavailable, unavailable, unavailable, unavailable],
      [
        { patientId: patient, box: boxId('BOX-7') },
        { patientId: unknown, box: boxId('BOX-8') },
      ],
    );
    await assign.execute(patient);
    await assign.execute(other);
    clock.advanceMinutes(5);

    expect(await reconcile.execute()).toEqual([{ patientId: patient, box: boxId('BOX-7') }]);
    expect(uow.state.bedAssignments.get(patient)).toMatchObject({
      status: BedAssignmentStatus.ASSIGNED,
      box: boxId('BOX-7'),
      source: 'RECONCILIATION',
      attempts: 3,
      updatedAt: clock.now(),
    });
    expect(uow.state.bedAssignments.get(other)?.status).toBe(BedAssignmentStatus.PENDING_BOX);
    expect(uow.state.bedAssignments.has(unknown)).toBe(false);
    expect(bedAudit(uow).at(-1)).toEqual({
      kind: 'BED_ASSIGNMENT_SUCCEEDED',
      details: {
        box: 'BOX-7',
        attempts: 3,
        source: 'RECONCILIATION',
        idempotencyKey: bedAssignmentKeyFor(patient),
      },
    });

    // Reconciliar de nuevo no repite efectos.
    const auditSize = uow.state.audit.length;
    expect(await reconcile.execute()).toEqual([]);
    expect(uow.state.audit).toHaveLength(auditSize);
  });
});
