import { BED_CONNECTOR_POLICY } from '@vitalflow/shared';
import { AssignBedUseCase } from '../../apps/api/src/application/beds/assign-bed.use-case';
import {
  BedAssignmentStatus,
  bedAssignmentKeyFor,
} from '../../apps/api/src/domain/beds/bed-assignment';
import { patientId } from '../../apps/api/src/domain/value-objects/identifiers';
import { HttpBedAssignmentGateway } from '../../apps/api/src/infrastructure/beds/http-bed-assignment.gateway';
import {
  createBedsSimulatorServer,
  createSilentLogger,
  type BedsSimulatorServerHandle,
  type RandomSource,
} from '../../apps/beds-simulator/src/index';

function scriptedRandom(values: readonly number[]): RandomSource {
  let index = 0;
  return {
    next(): number {
      const value = values[index];
      if (value === undefined) {
        return 0.9;
      }
      index += 1;
      return value;
    },
  };
}

/**
 * Conector HTTP (VF-010) contra el simulador real (VF-009) en proceso.
 * Sin PostgreSQL. Todas las pruebas son 100 % deterministas (sin ramas condicionales, O1).
 */
describe('Conector HTTP de camas (VF-010)', () => {
  const handles: BedsSimulatorServerHandle[] = [];

  async function startSimulator(
    options: Parameters<typeof createBedsSimulatorServer>[0],
  ): Promise<string> {
    const handle = createBedsSimulatorServer({
      logger: createSilentLogger(),
      ...options,
      config: {
        host: '127.0.0.1',
        port: 0,
        fastMode: true,
        ...options?.config,
      },
    });
    handles.push(handle);
    const started = await handle.start();
    return started.url;
  }

  afterEach(async () => {
    while (handles.length > 0) {
      const handle = handles.pop();
      if (handle !== undefined) {
        await handle.close();
      }
    }
  });

  it('asigna un box, reutiliza la misma clave y lista el estado sin doble asignación', async () => {
    const baseUrl = await startSimulator({
      config: { failureRate: 0, minLatencyMs: 0, maxLatencyMs: 0 },
    });
    const gateway = new HttpBedAssignmentGateway({ baseUrl });
    const patient = patientId('PAC-T101');
    const key = bedAssignmentKeyFor(patient);

    const first = await gateway.requestAssignment(
      patient,
      key,
      BED_CONNECTOR_POLICY.attemptTimeoutMs,
    );
    expect(first.kind).toBe('ASSIGNED');

    const reuse = await gateway.requestAssignment(
      patient,
      key,
      BED_CONNECTOR_POLICY.attemptTimeoutMs,
    );
    expect(reuse).toEqual(first);

    const listed = await gateway.listAssignments();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.patientId).toBe(patient);
  });

  it('CA5 HTTP real: 503, 503, 200 ⇒ una sola asignación en exactamente 3 intentos', async () => {
    // Cada llamada consume [latencia, falla]: 0.05 < 0.2 ⇒ 503; 0.9 >= 0.2 ⇒ 200.
    const baseUrl = await startSimulator({
      random: scriptedRandom([0, 0.05, 0, 0.05, 0, 0.9]),
      delay: () => Promise.resolve(),
    });
    const gateway = new HttpBedAssignmentGateway({ baseUrl });
    const patient = patientId('PAC-T201');
    const result = await new AssignBedUseCase(gateway).execute(patient);

    expect(result.kind).toBe('ASSIGNED');
    expect(result.attempts).toBe(3);
    if (result.kind === 'ASSIGNED') {
      const listed = await gateway.listAssignments();
      expect(listed).toHaveLength(1);
      expect(listed[0]).toEqual({ patientId: patient, box: result.box });
    }
  });

  it('CA6 HTTP real: 3 × 503 ⇒ PENDING_BOX (attempts === 3) y 0 asignaciones en GET /estado', async () => {
    const baseUrl = await startSimulator({
      config: { failureRate: 1, minLatencyMs: 0, maxLatencyMs: 0 },
      delay: () => Promise.resolve(),
    });
    const gateway = new HttpBedAssignmentGateway({ baseUrl });
    const patient = patientId('PAC-T202');
    const result = await new AssignBedUseCase(gateway).execute(patient);

    expect(result).toEqual({
      kind: 'PENDING_BOX',
      status: BedAssignmentStatus.PENDING_BOX,
      attempts: 3,
      idempotencyKey: bedAssignmentKeyFor(patient),
      lastAttempt: { kind: 'UNAVAILABLE', httpStatus: 503 },
    });
    expect(await gateway.listAssignments()).toEqual([]);
  });

  it('TIMEOUT corto con respuesta perdida: el reintento con la misma clave recupera el box sin duplicar', async () => {
    const baseUrl = await startSimulator({
      config: {
        seed: 'vf010-timeout',
        fastMode: false,
        minLatencyMs: 200,
        maxLatencyMs: 200,
        failureRate: 0,
      },
      delay: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
    const gateway = new HttpBedAssignmentGateway({ baseUrl });
    const patient = patientId('PAC-T301');
    const key = bedAssignmentKeyFor(patient);

    const timedOut = await gateway.requestAssignment(patient, key, 50);
    expect(timedOut.kind).toBe('TIMEOUT');

    // Esperar a que el intento en vuelo confirme en el simulador (O1/C3).
    await new Promise((resolve) => setTimeout(resolve, 250));

    const recovered = await gateway.requestAssignment(patient, key, 3_000);
    expect(recovered.kind).toBe('ASSIGNED');
    expect(await gateway.listAssignments()).toHaveLength(1);
  });

  it('409 por otra clave no asigna un segundo box y reporta TRANSPORT_ERROR', async () => {
    const baseUrl = await startSimulator({
      config: { failureRate: 0, minLatencyMs: 0, maxLatencyMs: 0 },
      delay: () => Promise.resolve(),
    });
    const gateway = new HttpBedAssignmentGateway({ baseUrl });
    const patient = patientId('PAC-T401');

    const assigned = await new AssignBedUseCase(gateway).execute(patient);
    expect(assigned.kind).toBe('ASSIGNED');
    expect(assigned.attempts).toBe(1);

    const conflict = await gateway.requestAssignment(patient, 'otra-clave-distinta', 3_000);
    expect(conflict.kind).toBe('TRANSPORT_ERROR');
    expect((await gateway.listAssignments()).filter((a) => a.patientId === patient)).toHaveLength(
      1,
    );
  });

  it('O3: listAssignments aplica timeout cuando GET /estado no responde a tiempo', async () => {
    const hangingFetch: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const abortErr = new Error('aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
        });
      });

    const gateway = new HttpBedAssignmentGateway({
      baseUrl: 'http://127.0.0.1:1',
      fetchImpl: hangingFetch,
      listTimeoutMs: 40,
    });

    await expect(gateway.listAssignments()).rejects.toThrow(/tiempo máximo de 40 ms/);
  });
});
