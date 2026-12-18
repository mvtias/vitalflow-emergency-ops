import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  AssignBedUseCase,
  type AssignBedResult,
} from '../../apps/api/src/application/beds/assign-bed.use-case';
import type {
  BedAssignmentAttempt,
  BedAssignmentGateway,
  RemoteBedAssignment,
} from '../../apps/api/src/application/ports/bed-assignment.gateway.port';
import {
  BedAssignmentStatus,
  bedAssignmentKeyFor,
} from '../../apps/api/src/domain/beds/bed-assignment';
import { patientId, type PatientId } from '../../apps/api/src/domain/value-objects/identifiers';
import { HttpBedAssignmentGateway } from '../../apps/api/src/infrastructure/beds/http-bed-assignment.gateway';
import {
  createBedsSimulatorServer,
  createSilentLogger,
  type BedsSimulatorServerHandle,
} from '../../apps/beds-simulator/src/index';

/** Verifica invariantes globales sobre `GET /estado`: sin doble box ni colisión de box. */
function assertUniqueAssignments(assignments: readonly RemoteBedAssignment[]): void {
  const seenPatients = new Set<string>();
  const seenBoxes = new Set<string>();

  for (const row of assignments) {
    expect(seenPatients.has(row.patientId)).toBe(false);
    expect(seenBoxes.has(row.box)).toBe(false);
    seenPatients.add(row.patientId);
    seenBoxes.add(row.box);
  }
}

/** Envuelve un gateway real recortando solo el timeout para ejercicios deterministas rápidos. */
function withCappedTimeout(
  inner: BedAssignmentGateway,
  maxTimeoutMs: number,
): BedAssignmentGateway {
  return {
    requestAssignment(
      patient: PatientId,
      idempotencyKey: string,
      timeoutMs: number,
    ): Promise<BedAssignmentAttempt> {
      return inner.requestAssignment(patient, idempotencyKey, Math.min(timeoutMs, maxTimeoutMs));
    },
    listAssignments(): Promise<readonly RemoteBedAssignment[]> {
      return inner.listAssignments();
    },
  };
}

interface RawServerHandle {
  readonly url: string;
  close(): Promise<void>;
}

async function startRawHttpServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<RawServerHandle> {
  const sockets = new Set<import('node:net').Socket>();
  const server = http.createServer(handler);
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(address.port)}`,
    close(): Promise<void> {
      for (const socket of sockets) {
        socket.destroy();
      }
      return new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    },
  };
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Suite determinista de caos y resiliencia del conector de camas (VF-016 / CA5 / CA6 / Q34).
 *
 * Usa exclusivamente pacientes sintéticos (`PAC-T###`), semillas fijas y servidores HTTP locales
 * sobre loopback. No depende de PostgreSQL ni de `data/official/`.
 */
describe('Caos y resiliencia del conector de camas (VF-016)', () => {
  const simulatorHandles: BedsSimulatorServerHandle[] = [];
  const rawHandles: RawServerHandle[] = [];

  async function startSimulator(
    options: Parameters<typeof createBedsSimulatorServer>[0],
  ): Promise<{ readonly url: string; readonly handle: BedsSimulatorServerHandle }> {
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
    simulatorHandles.push(handle);
    const started = await handle.start();
    return { url: started.url, handle };
  }

  afterEach(async () => {
    while (simulatorHandles.length > 0) {
      const handle = simulatorHandles.pop();
      if (handle !== undefined) {
        await handle.close();
      }
    }
    while (rawHandles.length > 0) {
      const handle = rawHandles.pop();
      if (handle !== undefined) {
        await handle.close();
      }
    }
  });

  it('S1: misma semilla produce resultados idénticos bajo 503/latencia sembrados y 0 dobles boxes', async () => {
    const patients = Array.from({ length: 25 }, (_, i) =>
      patientId(`PAC-T${String(101 + i).padStart(3, '0')}`),
    );

    async function runSeededBatch(): Promise<{
      readonly results: readonly AssignBedResult[];
      readonly remote: readonly RemoteBedAssignment[];
    }> {
      const { url } = await startSimulator({
        config: {
          seed: 'vf016-chaos-burst',
          failureRate: 0.2,
          minLatencyMs: 0,
          maxLatencyMs: 6_000,
          fastMode: true,
        },
        delay: () => Promise.resolve(),
      });
      const gateway = new HttpBedAssignmentGateway({ baseUrl: url });
      const useCase = new AssignBedUseCase(gateway);

      const results: AssignBedResult[] = [];
      for (const patient of patients) {
        results.push(await useCase.execute(patient));
      }
      const remote = await gateway.listAssignments();
      return { results, remote };
    }

    const firstRun = await runSeededBatch();
    const secondRun = await runSeededBatch();

    expect(secondRun.results).toEqual(firstRun.results);
    expect(secondRun.remote).toEqual(firstRun.remote);

    assertUniqueAssignments(firstRun.remote);

    const retriedSuccesses = firstRun.results.filter(
      (r) => r.kind === 'ASSIGNED' && r.attempts > 1,
    );
    expect(retriedSuccesses.length).toBeGreaterThan(0);

    const assignedCount = firstRun.results.filter((r) => r.kind === 'ASSIGNED').length;
    expect(firstRun.remote).toHaveLength(assignedCount);
  });

  it('S2: recuperación/reconciliación tras PENDING_BOX por 503 usando GET /estado y la misma clave (Q34)', async () => {
    const patients = Array.from({ length: 20 }, (_, i) =>
      patientId(`PAC-T${String(201 + i).padStart(3, '0')}`),
    );

    // Fase 1: falla severa (55 % de 503) produce mezcla determinista de ASSIGNED y PENDING_BOX.
    let currentFailureRate = 0.55;
    let seedState = 0x51a7f016;
    const controllableRandom = {
      next(): number {
        seedState = (seedState + 0x6d2b79f5) | 0;
        let t = Math.imul(seedState ^ (seedState >>> 15), 1 | seedState);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        const u = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        // El simulador consume [latencia, falla]; ajustar la falla solo cuando queremos recuperar.
        return currentFailureRate === 0 ? 0.99 : u;
      },
    };

    const { url } = await startSimulator({
      config: {
        failureRate: 0.55,
        minLatencyMs: 0,
        maxLatencyMs: 0,
      },
      random: controllableRandom,
      delay: () => Promise.resolve(),
    });

    const gateway = new HttpBedAssignmentGateway({ baseUrl: url });
    const useCase = new AssignBedUseCase(gateway);

    const initialByPatient = new Map<PatientId, AssignBedResult>();
    for (const patient of patients) {
      initialByPatient.set(patient, await useCase.execute(patient));
    }

    const pendingPatients = patients.filter((p) => initialByPatient.get(p)?.kind === 'PENDING_BOX');
    const assignedPatients = patients.filter((p) => initialByPatient.get(p)?.kind === 'ASSIGNED');
    expect(pendingPatients.length).toBeGreaterThan(0);
    expect(assignedPatients.length).toBeGreaterThan(0);

    // Verificación vía GET /estado antes de reconciliar: ningún PENDING_BOX por 503 fue asignado.
    const beforeRecovery = await gateway.listAssignments();
    assertUniqueAssignments(beforeRecovery);
    expect(beforeRecovery).toHaveLength(assignedPatients.length);
    for (const pending of pendingPatients) {
      expect(beforeRecovery.some((row) => row.patientId === pending)).toBe(false);
    }

    // Fase 2: servicio recuperado — reintentar PENDING_BOX (y re-invocar un ASSIGNED) con misma clave.
    currentFailureRate = 0;
    for (const pending of pendingPatients) {
      const recovered = await useCase.execute(pending);
      expect(recovered.kind).toBe('ASSIGNED');
      expect(recovered.idempotencyKey).toBe(bedAssignmentKeyFor(pending));
    }

    const alreadyAssigned = assignedPatients[0];
    expect(alreadyAssigned).toBeDefined();
    if (alreadyAssigned !== undefined) {
      const prev = initialByPatient.get(alreadyAssigned);
      const replayed = await useCase.execute(alreadyAssigned);
      expect(replayed.kind).toBe('ASSIGNED');
      if (prev?.kind === 'ASSIGNED' && replayed.kind === 'ASSIGNED') {
        expect(replayed.box).toBe(prev.box);
      }
    }

    const afterRecovery = await gateway.listAssignments();
    assertUniqueAssignments(afterRecovery);
    expect(afterRecovery).toHaveLength(patients.length);
  });

  it('S3: 3 timeouts con operación en vuelo ⇒ PENDING_BOX coexiste con asignación remota y reconcilia mismo box (C3/Q34)', async () => {
    let completedDelays = 0;
    let resolveInFlight!: () => void;
    const allInFlightCompleted = new Promise<void>((resolve) => {
      resolveInFlight = resolve;
    });

    const { url } = await startSimulator({
      config: {
        seed: 'vf016-timeout-coexistence',
        fastMode: false,
        minLatencyMs: 220,
        maxLatencyMs: 220,
        failureRate: 0,
      },
      delay: async (ms: number) => {
        await new Promise((resolve) => setTimeout(resolve, ms));
        completedDelays += 1;
        if (completedDelays === 3) {
          resolveInFlight();
        }
      },
    });

    const realGateway = new HttpBedAssignmentGateway({ baseUrl: url });
    const shortTimeoutUseCase = new AssignBedUseCase(withCappedTimeout(realGateway, 45));
    const patient = patientId('PAC-T301');

    // Los 3 intentos expiran mientras el primero sigue en vuelo y confirma en el simulador.
    const firstResult = await shortTimeoutUseCase.execute(patient);
    expect(firstResult).toEqual({
      kind: 'PENDING_BOX',
      status: BedAssignmentStatus.PENDING_BOX,
      attempts: 3,
      idempotencyKey: bedAssignmentKeyFor(patient),
      lastAttempt: { kind: 'TIMEOUT' },
    });

    // Esperar de forma determinista a que drenen exactamente los 3 intentos en vuelo.
    await allInFlightCompleted;

    // Coexistencia C3: remoto tiene exactamente 1 box para el paciente (sin doble box).
    const remote = await realGateway.listAssignments();
    assertUniqueAssignments(remote);
    const remoteForPatient = remote.filter((row) => row.patientId === patient);
    expect(remoteForPatient).toHaveLength(1);
    const committedBox = remoteForPatient[0]?.box;
    expect(committedBox).toBeDefined();

    // Reconciliación posterior con timeout normal y misma clave ⇒ devuelve exactamente el mismo box.
    const reconciled = await new AssignBedUseCase(realGateway).execute(patient);
    expect(reconciled.kind).toBe('ASSIGNED');
    if (reconciled.kind === 'ASSIGNED') {
      expect(reconciled.box).toBe(committedBox);
    }

    const remoteAfter = await realGateway.listAssignments();
    assertUniqueAssignments(remoteAfter);
    expect(remoteAfter).toHaveLength(1);
  });

  it('S4: 10 conectores concurrentes sobre el mismo paciente bajo 503 y latencia sembrada ⇒ 1 solo box (Q34)', async () => {
    const { url } = await startSimulator({
      config: {
        seed: 'vf016-same-patient-race',
        failureRate: 0.2,
        minLatencyMs: 10,
        maxLatencyMs: 80,
        fastMode: false,
      },
      delay: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
    });

    const gateway = new HttpBedAssignmentGateway({ baseUrl: url });
    const useCase = new AssignBedUseCase(gateway);
    const patient = patientId('PAC-T401');

    const results = await Promise.all(Array.from({ length: 10 }, () => useCase.execute(patient)));

    const assigned = results.filter(
      (r): r is Extract<AssignBedResult, { kind: 'ASSIGNED' }> => r.kind === 'ASSIGNED',
    );
    expect(assigned.length).toBeGreaterThan(0);

    const uniqueBoxes = new Set(assigned.map((r) => r.box));
    expect(uniqueBoxes.size).toBe(1);

    const remote = await gateway.listAssignments();
    assertUniqueAssignments(remote);
    expect(remote).toEqual([{ patientId: patient, box: assigned[0]?.box }]);
  });

  it('S5: ráfaga concurrente mixta (20 pacientes distintos + duplicados simultáneos) preserva invariantes globales', async () => {
    const { url } = await startSimulator({
      config: {
        seed: 'vf016-mixed-race',
        failureRate: 0.2,
        minLatencyMs: 5,
        maxLatencyMs: 40,
        fastMode: false,
      },
      delay: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
    });

    const gateway = new HttpBedAssignmentGateway({ baseUrl: url });
    const useCase = new AssignBedUseCase(gateway);

    const uniquePatients = Array.from({ length: 20 }, (_, i) =>
      patientId(`PAC-T${String(501 + i).padStart(3, '0')}`),
    );
    // Mezclar 20 pacientes únicos + 10 duplicados concurrentes sobre los primeros 10.
    const workload: readonly PatientId[] = [...uniquePatients, ...uniquePatients.slice(0, 10)];

    const results = await Promise.all(
      workload.map(async (patient) => ({ patient, result: await useCase.execute(patient) })),
    );

    const remote = await gateway.listAssignments();
    assertUniqueAssignments(remote);
    const remoteByPatient = new Map(remote.map((row) => [row.patientId, row.box]));

    for (const { patient, result } of results) {
      expect(result.attempts).toBeGreaterThanOrEqual(1);
      expect(result.attempts).toBeLessThanOrEqual(3);
      if (result.kind === 'ASSIGNED') {
        expect(remoteByPatient.get(patient)).toBe(result.box);
      }
    }
  });

  it('S6: servidor caído / puerto cerrado ⇒ PENDING_BOX en 1 intento con TRANSPORT_ERROR', async () => {
    // Obtener un puerto libre y cerrarlo de inmediato para garantizar conexión rechazada.
    const probe = await startRawHttpServer((_req, res) => {
      res.statusCode = 200;
      res.end();
    });
    const closedUrl = probe.url;
    await probe.close();

    const gateway = new HttpBedAssignmentGateway({ baseUrl: closedUrl });
    const patient = patientId('PAC-T601');

    const result = await new AssignBedUseCase(gateway).execute(patient);
    expect(result.kind).toBe('PENDING_BOX');
    expect(result.status).toBe(BedAssignmentStatus.PENDING_BOX);
    expect(result.attempts).toBe(1);
    if (result.kind === 'PENDING_BOX') {
      expect(result.lastAttempt.kind).toBe('TRANSPORT_ERROR');
    }
  });

  it('S7: respuestas hostiles/corruptas (500, JSON truncado, paciente alterado, esquema inválido) y recuperación 503→timeout→200', async () => {
    const capturedKeys: string[] = [];
    let sequenceStep = 0;

    const server = await startRawHttpServer((req, res) => {
      void (async () => {
        const body = await readBody(req);
        const parsed = body.length > 0 ? (JSON.parse(body) as Record<string, unknown>) : {};
        const paciente = typeof parsed['paciente_id'] === 'string' ? parsed['paciente_id'] : '';
        const clave = typeof parsed['clave'] === 'string' ? parsed['clave'] : '';

        if (paciente === 'PAC-T701') {
          res.statusCode = 500;
          res.end('internal failure');
          return;
        }
        if (paciente === 'PAC-T702') {
          res.statusCode = 200;
          res.setHeader('content-type', 'application/json');
          res.end('{"paciente_id":"PAC-T702"');
          return;
        }
        if (paciente === 'PAC-T703') {
          res.statusCode = 200;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ paciente_id: 'PAC-T999', box: 'BOX-9' }));
          return;
        }
        if (paciente === 'PAC-T704') {
          res.statusCode = 200;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (paciente === 'PAC-T705') {
          capturedKeys.push(clave);
          sequenceStep += 1;
          if (sequenceStep === 1) {
            res.statusCode = 503;
            res.end(JSON.stringify({ error: 'SERVICE_UNAVAILABLE' }));
            return;
          }
          if (sequenceStep === 2) {
            // Retener respuesta para forzar TIMEOUT en el segundo intento sin dejar timers activos.
            const timer = setTimeout(() => {
              if (!res.writableEnded) {
                res.statusCode = 200;
                res.end(JSON.stringify({ paciente_id: paciente, box: 'BOX-77' }));
              }
            }, 300);
            timer.unref();
            return;
          }
          res.statusCode = 200;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ paciente_id: paciente, box: 'BOX-77' }));
          return;
        }

        res.statusCode = 404;
        res.end();
      })();
    });
    rawHandles.push(server);

    const gateway = new HttpBedAssignmentGateway({ baseUrl: server.url });
    const useCase = new AssignBedUseCase(gateway);

    for (const id of ['PAC-T701', 'PAC-T702', 'PAC-T703', 'PAC-T704'] as const) {
      const result = await useCase.execute(patientId(id));
      expect(result.kind).toBe('PENDING_BOX');
      expect(result.attempts).toBe(1);
      if (result.kind === 'PENDING_BOX') {
        expect(result.lastAttempt.kind).toBe('TRANSPORT_ERROR');
      }
    }

    // Secuencia mixta 503 → TIMEOUT → 200 con misma clave en los 3 intentos.
    const mixedUseCase = new AssignBedUseCase(withCappedTimeout(gateway, 60));
    const recovered = await mixedUseCase.execute(patientId('PAC-T705'));
    expect(recovered).toEqual({
      kind: 'ASSIGNED',
      status: BedAssignmentStatus.ASSIGNED,
      box: 'BOX-77',
      attempts: 3,
      idempotencyKey: bedAssignmentKeyFor(patientId('PAC-T705')),
    });
    expect(capturedKeys).toEqual([
      bedAssignmentKeyFor(patientId('PAC-T705')),
      bedAssignmentKeyFor(patientId('PAC-T705')),
      bedAssignmentKeyFor(patientId('PAC-T705')),
    ]);
  });

  it('S8: reinicio del simulador limpia estado volátil y GET /estado colgado expira por timeout acotado', async () => {
    const first = await startSimulator({
      config: { seed: 'vf016-restart', failureRate: 0, minLatencyMs: 0, maxLatencyMs: 0 },
      delay: () => Promise.resolve(),
    });
    const gateway1 = new HttpBedAssignmentGateway({ baseUrl: first.url });
    const patient = patientId('PAC-T801');

    const assigned = await new AssignBedUseCase(gateway1).execute(patient);
    expect(assigned.kind).toBe('ASSIGNED');
    expect(await gateway1.listAssignments()).toHaveLength(1);

    // Simular reinicio del proceso del simulador.
    await first.handle.close();
    const second = await startSimulator({
      config: { seed: 'vf016-restart', failureRate: 0, minLatencyMs: 0, maxLatencyMs: 0 },
      delay: () => Promise.resolve(),
    });
    const gateway2 = new HttpBedAssignmentGateway({ baseUrl: second.url });
    expect(await gateway2.listAssignments()).toEqual([]);

    // Servidor HTTP real que deja GET /estado sin responder ⇒ falla por listTimeoutMs sin colgar.
    const hangingServer = await startRawHttpServer((_req, _res) => {
      // Intencionalmente sin respuesta hasta que cierre el cliente/servidor.
    });
    rawHandles.push(hangingServer);

    const timedGateway = new HttpBedAssignmentGateway({
      baseUrl: hangingServer.url,
      listTimeoutMs: 50,
    });
    await expect(timedGateway.listAssignments()).rejects.toThrow(/tiempo máximo de 50 ms/);
  });
});
