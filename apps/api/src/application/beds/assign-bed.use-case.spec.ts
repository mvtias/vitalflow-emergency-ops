import { BED_CONNECTOR_POLICY } from '@vitalflow/shared';
import { BedAssignmentStatus, bedAssignmentKeyFor } from '../../domain/beds/bed-assignment';
import { boxId, patientId } from '../../domain/value-objects/identifiers';
import type {
  BedAssignmentAttempt,
  BedAssignmentGateway,
  RemoteBedAssignment,
} from '../ports/bed-assignment.gateway.port';
import { AssignBedUseCase } from './assign-bed.use-case';

class FakeGateway implements BedAssignmentGateway {
  readonly calls: Array<{ patient: string; key: string; timeoutMs: number }> = [];
  private readonly script: BedAssignmentAttempt[];

  constructor(script: BedAssignmentAttempt[]) {
    this.script = [...script];
  }

  requestAssignment(
    patient: ReturnType<typeof patientId>,
    idempotencyKey: string,
    timeoutMs: number,
  ): Promise<BedAssignmentAttempt> {
    this.calls.push({ patient, key: idempotencyKey, timeoutMs });
    const next = this.script.shift();
    if (next === undefined) {
      throw new Error('FakeGateway: sin más respuestas scriptadas.');
    }
    return Promise.resolve(next);
  }

  listAssignments(): Promise<readonly RemoteBedAssignment[]> {
    return Promise.resolve([]);
  }
}

describe('AssignBedUseCase (VF-010)', () => {
  const patient = patientId('PAC-T10');

  it('reutiliza la clave determinista y el timeout oficial en cada intento', async () => {
    const gateway = new FakeGateway([
      { kind: 'UNAVAILABLE', httpStatus: 503 },
      { kind: 'ASSIGNED', box: boxId('BOX-1') },
    ]);
    const result = await new AssignBedUseCase(gateway).execute(patient);

    expect(result.kind).toBe('ASSIGNED');
    expect(gateway.calls).toHaveLength(2);
    for (const call of gateway.calls) {
      expect(call.key).toBe(bedAssignmentKeyFor(patient));
      expect(call.timeoutMs).toBe(BED_CONNECTOR_POLICY.attemptTimeoutMs);
    }
  });

  it('CA5: 503, 503, éxito ⇒ una sola asignación lógica (mismo box, 3 intentos máx.)', async () => {
    const gateway = new FakeGateway([
      { kind: 'UNAVAILABLE', httpStatus: 503 },
      { kind: 'UNAVAILABLE', httpStatus: 503 },
      { kind: 'ASSIGNED', box: boxId('BOX-7') },
    ]);
    const result = await new AssignBedUseCase(gateway).execute(patient);

    expect(result).toEqual({
      kind: 'ASSIGNED',
      status: BedAssignmentStatus.ASSIGNED,
      box: boxId('BOX-7'),
      attempts: 3,
      idempotencyKey: bedAssignmentKeyFor(patient),
    });
    expect(gateway.calls).toHaveLength(1 + BED_CONNECTOR_POLICY.maxRetries);
  });

  it('CA6: agotar reintentos con 503 ⇒ PENDING_BOX', async () => {
    const gateway = new FakeGateway([
      { kind: 'UNAVAILABLE', httpStatus: 503 },
      { kind: 'UNAVAILABLE', httpStatus: 503 },
      { kind: 'UNAVAILABLE', httpStatus: 503 },
    ]);
    const result = await new AssignBedUseCase(gateway).execute(patient);

    expect(result.kind).toBe('PENDING_BOX');
    if (result.kind === 'PENDING_BOX') {
      expect(result.status).toBe(BedAssignmentStatus.PENDING_BOX);
      expect(result.attempts).toBe(1 + BED_CONNECTOR_POLICY.maxRetries);
      expect(result.lastAttempt).toEqual({ kind: 'UNAVAILABLE', httpStatus: 503 });
    }
  });

  it('reintenta tras TIMEOUT y recupera el box (respuesta perdida)', async () => {
    const gateway = new FakeGateway([
      { kind: 'TIMEOUT' },
      { kind: 'ASSIGNED', box: boxId('BOX-2') },
    ]);
    const result = await new AssignBedUseCase(gateway).execute(patient);
    expect(result.kind).toBe('ASSIGNED');
    if (result.kind === 'ASSIGNED') {
      expect(result.box).toBe(boxId('BOX-2'));
      expect(result.attempts).toBe(2);
    }
  });

  it('no reintenta TRANSPORT_ERROR (p. ej. 409) y reporta los intentos reales en PENDING_BOX', async () => {
    const gateway = new FakeGateway([
      { kind: 'TRANSPORT_ERROR', message: 'HTTP 409: PATIENT_ALREADY_ASSIGNED' },
    ]);
    const result = await new AssignBedUseCase(gateway).execute(patient);
    expect(result.kind).toBe('PENDING_BOX');
    expect(result.attempts).toBe(1);
    expect(gateway.calls).toHaveLength(1);
  });

  it('reporta attempts === 2 si falla con 503 y luego recibe TRANSPORT_ERROR no reintentable', async () => {
    const gateway = new FakeGateway([
      { kind: 'UNAVAILABLE', httpStatus: 503 },
      { kind: 'TRANSPORT_ERROR', message: 'HTTP 400: solicitud inválida' },
    ]);
    const result = await new AssignBedUseCase(gateway).execute(patient);
    expect(result.kind).toBe('PENDING_BOX');
    expect(result.attempts).toBe(2);
    expect(gateway.calls).toHaveLength(2);
  });
});
