import { BEDS_CONTRACT } from '@vitalflow/shared';
import type { RandomSource } from './random';
import { BedsSimulatorEngine } from './simulator-engine';

function sequenceRandom(values: readonly number[]): RandomSource {
  let index = 0;
  return {
    next(): number {
      const value = values[index % values.length] ?? 0.5;
      index += 1;
      return value;
    },
  };
}

const instantDelay = async (): Promise<void> => Promise.resolve();

interface Deferred {
  readonly promise: Promise<void>;
  resolve(): void;
}

function createDeferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('Motor del simulador de camas (BedsSimulatorEngine)', () => {
  it('asigna boxes secuenciales sin imponer capacidad máxima artificial', async () => {
    // Cada intento toma (latencia, fallo>=0.2)
    const engine = new BedsSimulatorEngine({
      random: sequenceRandom([0.5, 0.5]),
      delay: instantDelay,
    });

    const boxes: string[] = [];
    for (let i = 1; i <= 15; i += 1) {
      const outcome = await engine.assign({
        paciente_id: `PAC-${i}`,
        clave: `asignacion-PAC-${i}`,
      });
      expect(outcome.kind).toBe('ASSIGNED');
      if (outcome.kind === 'ASSIGNED') {
        boxes.push(outcome.response.box);
      }
    }

    expect(boxes[0]).toBe('BOX-1');
    expect(boxes[14]).toBe('BOX-15');
    expect(engine.getStatus()).toHaveLength(15);
  });

  it('calcula latencias dentro de [0, 6000] ms en modo normal y divididas por 10 en modo rápido', async () => {
    const observedNormal: number[] = [];
    const normal = new BedsSimulatorEngine({
      random: sequenceRandom([0, 0.5, 0.5, 0.5, 1, 0.5]),
      fastMode: false,
      delay: async (ms) => {
        observedNormal.push(ms);
      },
    });

    const observedFast: number[] = [];
    const fast = new BedsSimulatorEngine({
      random: sequenceRandom([0, 0.5, 0.5, 0.5, 1, 0.5]),
      fastMode: true,
      delay: async (ms) => {
        observedFast.push(ms);
      },
    });

    for (let i = 1; i <= 3; i += 1) {
      await normal.assign({ paciente_id: `PAC-N${i}`, clave: `k-n-${i}` });
      await fast.assign({ paciente_id: `PAC-F${i}`, clave: `k-f-${i}` });
    }

    expect(observedNormal).toEqual([0, 3000, 6000]);
    expect(observedFast).toEqual([0, 300, 600]);
    for (const ms of observedNormal) {
      expect(ms).toBeGreaterThanOrEqual(BEDS_CONTRACT.minLatencyMs);
      expect(ms).toBeLessThanOrEqual(BEDS_CONTRACT.maxLatencyMs);
    }
    for (const ms of observedFast) {
      expect(ms).toBeGreaterThanOrEqual(0);
      expect(ms).toBeLessThanOrEqual(BEDS_CONTRACT.maxLatencyMs / BEDS_CONTRACT.fastModeDivisor);
    }
  });

  it('simula HTTP 503 exactamente en el umbral 1/5 sin asignar box y permite reintentar con la misma clave', async () => {
    // Intento 1: fallo (0.199 < 0.2), Intento 2: fallo (0.0 < 0.2), Intento 3: éxito (0.2 >= 0.2)
    const engine = new BedsSimulatorEngine({
      random: sequenceRandom([0.1, 0.199, 0.2, 0.0, 0.3, 0.2]),
      delay: instantDelay,
    });

    const req = { paciente_id: 'PAC-T201', clave: 'asignacion-PAC-T201' };

    const first = await engine.assign(req);
    expect(first).toMatchObject({ kind: 'UNAVAILABLE', httpStatus: 503 });
    expect(engine.getStatus()).toEqual([]);

    const second = await engine.assign(req);
    expect(second).toMatchObject({ kind: 'UNAVAILABLE', httpStatus: 503 });
    expect(engine.getStatus()).toEqual([]);

    const third = await engine.assign(req);
    expect(third).toMatchObject({
      kind: 'ASSIGNED',
      idempotentReplay: false,
      response: { paciente_id: 'PAC-T201', box: 'BOX-1' },
    });
    expect(engine.getStatus()).toEqual([{ paciente_id: 'PAC-T201', box: 'BOX-1' }]);
  });

  it('garantiza idempotencia: misma clave y mismo paciente devuelven siempre el mismo box', async () => {
    const engine = new BedsSimulatorEngine({
      random: sequenceRandom([0.2, 0.9]),
      delay: instantDelay,
    });

    const req = { paciente_id: 'PAC-T301', clave: 'asignacion-PAC-T301' };
    const first = await engine.assign(req);
    const second = await engine.assign(req);
    const third = await engine.assign(req);

    expect(first).toMatchObject({
      kind: 'ASSIGNED',
      response: { paciente_id: 'PAC-T301', box: 'BOX-1' },
    });
    expect(second).toMatchObject({
      kind: 'REUSED',
      response: { paciente_id: 'PAC-T301', box: 'BOX-1' },
    });
    expect(third).toMatchObject({
      kind: 'REUSED',
      response: { paciente_id: 'PAC-T301', box: 'BOX-1' },
    });
    expect(engine.getStatus()).toEqual([{ paciente_id: 'PAC-T301', box: 'BOX-1' }]);
  });

  it('rechaza misma clave usada por otro paciente (KEY_CONFLICT) sin alterar el estado', async () => {
    const engine = new BedsSimulatorEngine({
      random: sequenceRandom([0.2, 0.9]),
      delay: instantDelay,
    });

    await engine.assign({ paciente_id: 'PAC-T401', clave: 'clave-compartida' });
    const conflict = await engine.assign({ paciente_id: 'PAC-T402', clave: 'clave-compartida' });

    expect(conflict).toMatchObject({ kind: 'KEY_CONFLICT', existingPatientId: 'PAC-T401' });
    expect(engine.getStatus()).toEqual([{ paciente_id: 'PAC-T401', box: 'BOX-1' }]);
  });

  it('impide doble asignación cuando el mismo paciente llega con otra clave (PATIENT_CONFLICT)', async () => {
    const engine = new BedsSimulatorEngine({
      random: sequenceRandom([0.2, 0.9]),
      delay: instantDelay,
    });

    await engine.assign({ paciente_id: 'PAC-T501', clave: 'clave-original' });
    const conflict = await engine.assign({ paciente_id: 'PAC-T501', clave: 'clave-distinta' });

    expect(conflict).toMatchObject({ kind: 'PATIENT_CONFLICT', existingBox: 'BOX-1' });
    expect(engine.getStatus()).toEqual([{ paciente_id: 'PAC-T501', box: 'BOX-1' }]);
  });

  it('reproduce exactamente la misma secuencia de latencias, fallas 503 y boxes con la misma semilla', async () => {
    const runWithSeed = async (seed: string) => {
      const engine = new BedsSimulatorEngine({ seed, fastMode: true, delay: instantDelay });
      const results = [];
      for (let i = 1; i <= 25; i += 1) {
        results.push(await engine.assign({ paciente_id: `PAC-S${i}`, clave: `clave-S${i}` }));
      }
      return { results, status: engine.getStatus() };
    };

    const runA = await runWithSeed('seed-reproducible-vf009');
    const runB = await runWithSeed('seed-reproducible-vf009');

    expect(runA).toEqual(runB);
    expect(runA.results.some((r) => r.kind === 'UNAVAILABLE')).toBe(true);
    expect(runA.results.some((r) => r.kind === 'ASSIGNED')).toBe(true);
  });

  it('mantiene tasa de fallas 503 coherente con 1/5 sobre una muestra determinista grande', async () => {
    const engine = new BedsSimulatorEngine({
      seed: 'muestra-tasa-503',
      fastMode: true,
      delay: instantDelay,
    });

    let failures = 0;
    const total = 1000;
    for (let i = 1; i <= total; i += 1) {
      const outcome = await engine.assign({ paciente_id: `PAC-R${i}`, clave: `clave-R${i}` });
      expect(outcome.latencyMs).toBeGreaterThanOrEqual(0);
      expect(outcome.latencyMs).toBeLessThanOrEqual(600);
      if (outcome.kind === 'UNAVAILABLE') {
        failures += 1;
      }
    }

    // Con semilla fija el resultado es completamente determinista (esperado ~200 de 1000).
    expect(failures).toBeGreaterThanOrEqual(170);
    expect(failures).toBeLessThanOrEqual(230);
    expect(engine.getStatus()).toHaveLength(total - failures);
  });

  it('serializa solicitudes concurrentes para la misma clave y asigna exactamente un box', async () => {
    const firstGate = createDeferred();
    let callCount = 0;
    const engine = new BedsSimulatorEngine({
      random: sequenceRandom([0.5, 0.9]),
      delay: async () => {
        callCount += 1;
        if (callCount === 1) {
          await firstGate.promise;
        }
      },
    });

    const p1 = engine.assign({ paciente_id: 'PAC-C1', clave: 'clave-C1' });
    const p2 = engine.assign({ paciente_id: 'PAC-C1', clave: 'clave-C1' });

    firstGate.resolve();
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1).toMatchObject({
      kind: 'ASSIGNED',
      response: { paciente_id: 'PAC-C1', box: 'BOX-1' },
    });
    expect(r2).toMatchObject({ kind: 'REUSED', response: { paciente_id: 'PAC-C1', box: 'BOX-1' } });
    expect(engine.getStatus()).toEqual([{ paciente_id: 'PAC-C1', box: 'BOX-1' }]);
  });

  it('serializa solicitudes concurrentes del mismo paciente con claves distintas sin doble asignación', async () => {
    const firstGate = createDeferred();
    let callCount = 0;
    const engine = new BedsSimulatorEngine({
      random: sequenceRandom([0.5, 0.9]),
      delay: async () => {
        callCount += 1;
        if (callCount === 1) {
          await firstGate.promise;
        }
      },
    });

    const p1 = engine.assign({ paciente_id: 'PAC-C2', clave: 'clave-A' });
    const p2 = engine.assign({ paciente_id: 'PAC-C2', clave: 'clave-B' });

    firstGate.resolve();
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1).toMatchObject({
      kind: 'ASSIGNED',
      response: { paciente_id: 'PAC-C2', box: 'BOX-1' },
    });
    expect(r2).toMatchObject({ kind: 'PATIENT_CONFLICT', existingBox: 'BOX-1' });
    expect(engine.getStatus()).toEqual([{ paciente_id: 'PAC-C2', box: 'BOX-1' }]);
  });

  it('permite concurrencia real entre pacientes distintos con claves distintas', async () => {
    const gateA = createDeferred();
    const gateB = createDeferred();
    const enteredA = createDeferred();
    const enteredB = createDeferred();
    const started: string[] = [];

    const engine = new BedsSimulatorEngine({
      random: sequenceRandom([0.5, 0.9]),
      delay: async () => {
        if (started.length === 0) {
          started.push('A');
          enteredA.resolve();
          await gateA.promise;
        } else {
          started.push('B');
          enteredB.resolve();
          await gateB.promise;
        }
      },
    });

    const pA = engine.assign({ paciente_id: 'PAC-P1', clave: 'clave-P1' });
    const pB = engine.assign({ paciente_id: 'PAC-P2', clave: 'clave-P2' });

    // Si se bloquearan entre sí, 'B' nunca habría comenzado antes de resolver gateA.
    await Promise.all([enteredA.promise, enteredB.promise]);
    expect(started).toEqual(['A', 'B']);

    gateB.resolve();
    const resB = await pB;
    gateA.resolve();
    const resA = await pA;

    expect(resB).toMatchObject({
      kind: 'ASSIGNED',
      response: { paciente_id: 'PAC-P2', box: 'BOX-1' },
    });
    expect(resA).toMatchObject({
      kind: 'ASSIGNED',
      response: { paciente_id: 'PAC-P1', box: 'BOX-2' },
    });
  });

  it('no altera el estado interno al consultar getStatus ni al mutar su salida', async () => {
    const engine = new BedsSimulatorEngine({
      random: sequenceRandom([0.2, 0.9]),
      delay: instantDelay,
    });

    await engine.assign({ paciente_id: 'PAC-RO', clave: 'clave-RO' });
    const snapshot = engine.getStatus() as Array<{ paciente_id: string; box: string }>;
    snapshot[0]!.box = 'BOX-MUTADO';
    snapshot.push({ paciente_id: 'PAC-FAKE', box: 'BOX-999' });

    expect(engine.getStatus()).toEqual([{ paciente_id: 'PAC-RO', box: 'BOX-1' }]);
  });
});
