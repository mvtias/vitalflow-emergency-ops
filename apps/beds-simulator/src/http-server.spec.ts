import http from 'node:http';
import { parseAssignBedResponse, parseBedsStatusResponse } from '@vitalflow/shared';
import { createBedsSimulatorServer, type BedsSimulatorServerHandle } from './http-server';
import { createSilentLogger } from './logger';
import type { RandomSource } from './random';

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

describe('Servidor HTTP del simulador de camas (VF-009)', () => {
  const handles: BedsSimulatorServerHandle[] = [];

  async function startServer(options: Parameters<typeof createBedsSimulatorServer>[0] = {}) {
    const handle = createBedsSimulatorServer({
      logger: createSilentLogger(),
      ...options,
      config: { port: 0, ...options.config },
    });
    handles.push(handle);
    const info = await handle.start();
    return { handle, ...info };
  }

  afterEach(async () => {
    while (handles.length > 0) {
      const handle = handles.pop();
      if (handle) {
        await handle.close();
      }
    }
  });

  it('expone GET /health y GET /estado inicial cumpliendo los contratos compartidos', async () => {
    const { url } = await startServer({ delay: instantDelay });

    const healthRes = await fetch(`${url}/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toMatchObject({ status: 'ok', service: 'beds-simulator' });

    const statusRes = await fetch(`${url}/estado`);
    expect(statusRes.status).toBe(200);
    const statusJson: unknown = await statusRes.json();
    const parsed = parseBedsStatusResponse(statusJson);
    expect(parsed).toEqual({ ok: true, value: [] });
  });

  it('asigna un box con POST /asignar, valida respuesta oficial y conserva estado de solo lectura en GET /estado', async () => {
    const { url } = await startServer({
      random: sequenceRandom([0.1, 0.9]),
      delay: instantDelay,
    });

    const assignRes = await fetch(`${url}/asignar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paciente_id: 'PAC-T201', clave: 'asignacion-PAC-T201' }),
    });
    expect(assignRes.status).toBe(200);
    const parsedAssign = parseAssignBedResponse(await assignRes.json());
    expect(parsedAssign).toEqual({
      ok: true,
      value: { paciente_id: 'PAC-T201', box: 'BOX-1' },
    });

    const status1 = parseBedsStatusResponse(await (await fetch(`${url}/estado`)).json());
    const status2 = parseBedsStatusResponse(await (await fetch(`${url}/estado`)).json());
    expect(status1).toEqual({ ok: true, value: [{ paciente_id: 'PAC-T201', box: 'BOX-1' }] });
    expect(status2).toEqual(status1);
  });

  it('rechaza solicitudes inválidas según parseAssignBedRequest, JSON malformado y payloads excesivos', async () => {
    const { url } = await startServer({ delay: instantDelay });

    const missingField = await fetch(`${url}/asignar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paciente_id: 'PAC-T1' }),
    });
    expect(missingField.status).toBe(400);
    expect(await missingField.json()).toMatchObject({ error: 'VALIDATION_ERROR' });

    const extraField = await fetch(`${url}/asignar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paciente_id: 'PAC-T1', clave: 'k-1', extra: true }),
    });
    expect(extraField.status).toBe(400);

    const brokenJson = await fetch(`${url}/asignar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{no-es-json',
    });
    expect(brokenJson.status).toBe(400);
    expect(await brokenJson.json()).toMatchObject({ error: 'INVALID_JSON' });

    const emptyBody = await fetch(`${url}/asignar`, { method: 'POST' });
    expect(emptyBody.status).toBe(400);

    const hugeBody = await fetch(`${url}/asignar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paciente_id: 'PAC-T1', clave: 'a'.repeat(20_000) }),
    });
    expect(hugeBody.status).toBe(413);

    expect(await (await fetch(`${url}/estado`)).json()).toEqual([]);
  });

  it('reproduce falla 503, falla 503, éxito 200 con la misma clave y una sola asignación en GET /estado', async () => {
    const { url } = await startServer({
      random: sequenceRandom([0.1, 0.05, 0.2, 0.15, 0.3, 0.85, 0.1, 0.9]),
      delay: instantDelay,
    });
    const body = JSON.stringify({ paciente_id: 'PAC-TCA5', clave: 'asignacion-PAC-TCA5' });

    const r1 = await fetch(`${url}/asignar`, { method: 'POST', body });
    const r2 = await fetch(`${url}/asignar`, { method: 'POST', body });
    const r3 = await fetch(`${url}/asignar`, { method: 'POST', body });
    const r4 = await fetch(`${url}/asignar`, { method: 'POST', body });

    expect(r1.status).toBe(503);
    expect(r2.status).toBe(503);
    expect(r3.status).toBe(200);
    expect(r4.status).toBe(200);
    expect(await r3.json()).toEqual({ paciente_id: 'PAC-TCA5', box: 'BOX-1' });
    expect(await r4.json()).toEqual({ paciente_id: 'PAC-TCA5', box: 'BOX-1' });
    expect(await (await fetch(`${url}/estado`)).json()).toEqual([
      { paciente_id: 'PAC-TCA5', box: 'BOX-1' },
    ]);
  });

  it('responde 409 ante conflicto de clave con otro paciente o paciente con otra clave', async () => {
    const { url } = await startServer({
      random: sequenceRandom([0.1, 0.9]),
      delay: instantDelay,
    });

    const ok = await fetch(`${url}/asignar`, {
      method: 'POST',
      body: JSON.stringify({ paciente_id: 'PAC-T10', clave: 'clave-10' }),
    });
    expect(ok.status).toBe(200);

    const keyConflict = await fetch(`${url}/asignar`, {
      method: 'POST',
      body: JSON.stringify({ paciente_id: 'PAC-T11', clave: 'clave-10' }),
    });
    expect(keyConflict.status).toBe(409);
    expect(await keyConflict.json()).toMatchObject({ error: 'IDEMPOTENCY_KEY_CONFLICT' });

    const patientConflict = await fetch(`${url}/asignar`, {
      method: 'POST',
      body: JSON.stringify({ paciente_id: 'PAC-T10', clave: 'clave-otra' }),
    });
    expect(patientConflict.status).toBe(409);
    expect(await patientConflict.json()).toMatchObject({ error: 'PATIENT_ALREADY_ASSIGNED' });

    expect(await (await fetch(`${url}/estado`)).json()).toEqual([
      { paciente_id: 'PAC-T10', box: 'BOX-1' },
    ]);
  });

  it('evita doble asignación si el cliente corta la conexión por timeout antes de recibir la respuesta', async () => {
    const gate = createDeferred();
    const entered = createDeferred();
    let calls = 0;

    const { port, url } = await startServer({
      random: sequenceRandom([0.8, 0.9]),
      delay: async () => {
        calls += 1;
        if (calls === 1) {
          entered.resolve();
          await gate.promise;
        }
      },
    });

    const payload = JSON.stringify({ paciente_id: 'PAC-TO', clave: 'asignacion-PAC-TO' });

    // 1. Cliente envía solicitud y aborta el socket mientras el simulador procesa.
    const clientAbortPromise = new Promise<void>((resolve) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/asignar',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload),
          },
        },
        () => resolve(),
      );
      req.on('error', () => resolve());
      req.write(payload);
      req.end();

      void entered.promise.then(() => {
        req.destroy();
      });
    });

    await clientAbortPromise;

    // 2. El cliente reintenta con la misma clave mientras la primera sigue en vuelo.
    const retryPromise = fetch(`${url}/asignar`, { method: 'POST', body: payload });

    // 3. La primera asignación completa en el servidor (respuesta perdida) y libera el lock.
    gate.resolve();

    const retryRes = await retryPromise;
    expect(retryRes.status).toBe(200);
    expect(await retryRes.json()).toEqual({ paciente_id: 'PAC-TO', box: 'BOX-1' });
    expect(await (await fetch(`${url}/estado`)).json()).toEqual([
      { paciente_id: 'PAC-TO', box: 'BOX-1' },
    ]);
  });

  it('atiende solicitudes HTTP concurrentes para el mismo paciente con una única asignación', async () => {
    const gate = createDeferred();
    let calls = 0;

    const { url } = await startServer({
      random: sequenceRandom([0.2, 0.9]),
      delay: async () => {
        calls += 1;
        if (calls === 1) {
          await gate.promise;
        }
      },
    });

    const body = JSON.stringify({ paciente_id: 'PAC-PAR', clave: 'asignacion-PAC-PAR' });
    const reqs = [
      fetch(`${url}/asignar`, { method: 'POST', body }),
      fetch(`${url}/asignar`, { method: 'POST', body }),
      fetch(`${url}/asignar`, { method: 'POST', body }),
    ];

    gate.resolve();
    const responses = await Promise.all(reqs);
    const payloads = await Promise.all(responses.map((r) => r.json()));

    for (const r of responses) {
      expect(r.status).toBe(200);
    }
    expect(payloads).toEqual([
      { paciente_id: 'PAC-PAR', box: 'BOX-1' },
      { paciente_id: 'PAC-PAR', box: 'BOX-1' },
      { paciente_id: 'PAC-PAR', box: 'BOX-1' },
    ]);
    expect(await (await fetch(`${url}/estado`)).json()).toEqual([
      { paciente_id: 'PAC-PAR', box: 'BOX-1' },
    ]);
  });

  it('reproduce secuencia HTTP idéntica por semilla y respeta modo rápido con temporizador real', async () => {
    const runScenario = async () => {
      const { url } = await startServer({
        config: { seed: 'http-seed-vf009', fastMode: true },
        delay: instantDelay,
      });
      const outcomes: Array<{ status: number; body: unknown }> = [];
      for (let i = 1; i <= 10; i += 1) {
        const res = await fetch(`${url}/asignar`, {
          method: 'POST',
          body: JSON.stringify({ paciente_id: `PAC-H${i}`, clave: `clave-H${i}` }),
        });
        outcomes.push({ status: res.status, body: await res.json() });
      }
      return outcomes;
    };

    const run1 = await runScenario();
    const run2 = await runScenario();
    expect(run1).toEqual(run2);

    // Temporizador real en modo rápido con latencia exacta de 50 ms (raw 500 ms / 10)
    const { url } = await startServer({
      config: { fastMode: true },
      random: sequenceRandom([500 / 6000, 0.9]),
    });
    const startedAt = Date.now();
    const res = await fetch(`${url}/asignar`, {
      method: 'POST',
      body: JSON.stringify({ paciente_id: 'PAC-FAST', clave: 'clave-FAST' }),
    });
    const elapsedMs = Date.now() - startedAt;
    expect(res.status).toBe(200);
    expect(elapsedMs).toBeGreaterThanOrEqual(35);
    expect(elapsedMs).toBeLessThan(1000);
  });

  it('devuelve 405 en métodos no permitidos y 404 en rutas desconocidas', async () => {
    const { url } = await startServer({ delay: instantDelay });

    const getAssign = await fetch(`${url}/asignar`, { method: 'GET' });
    expect(getAssign.status).toBe(405);
    expect(getAssign.headers.get('allow')).toBe('POST');

    const postStatus = await fetch(`${url}/estado`, { method: 'POST' });
    expect(postStatus.status).toBe(405);
    expect(postStatus.headers.get('allow')).toBe('GET');

    const postHealth = await fetch(`${url}/health`, { method: 'POST' });
    expect(postHealth.status).toBe(405);

    const unknown = await fetch(`${url}/no-existe`);
    expect(unknown.status).toBe(404);
  });

  it('inicia con estado vacío y repite la secuencia de la semilla tras un reinicio del simulador', async () => {
    const firstInstance = await startServer({
      config: { seed: 'reinicio-vf009', fastMode: true },
      delay: instantDelay,
    });
    const firstRes = await fetch(`${firstInstance.url}/asignar`, {
      method: 'POST',
      body: JSON.stringify({ paciente_id: 'PAC-R1', clave: 'clave-R1' }),
    });
    const firstStatus = firstRes.status;
    const firstBody: unknown = await firstRes.json();
    await firstInstance.handle.close();

    const restarted = await startServer({
      config: { seed: 'reinicio-vf009', fastMode: true },
      delay: instantDelay,
    });
    expect(await (await fetch(`${restarted.url}/estado`)).json()).toEqual([]);

    const secondRes = await fetch(`${restarted.url}/asignar`, {
      method: 'POST',
      body: JSON.stringify({ paciente_id: 'PAC-R1', clave: 'clave-R1' }),
    });
    expect(secondRes.status).toBe(firstStatus);
    expect(await secondRes.json()).toEqual(firstBody);
  });
});
