import {
  executeEmergencyOperationsDemoCli,
  formatDemoReportText,
  parseDemoCliArgs,
} from './emergency-operations-demo.cli';
import { startScriptedDemoBedsServer } from './demo-beds-http-server';

describe('emergency-operations-demo CLI y servidor HTTP de demostración (VF-022)', () => {
  it('parsea argumentos del CLI', () => {
    expect(parseDemoCliArgs([])).toEqual({ json: false });
    expect(parseDemoCliArgs(['--json'])).toEqual({ json: true });
  });

  it('ejecuta la demo completa sobre HTTP loopback y formatea los 14 pasos', async () => {
    const report = await executeEmergencyOperationsDemoCli();
    const text = formatDemoReportText(report);

    expect(text).toContain('VitalFlow — Emergency Operations Engine');
    for (let step = 1; step <= 14; step += 1) {
      expect(text).toContain(`[${String(step)}]`);
    }
    expect(report.step9ImmediateBedAssignment.result.kind).toBe('ASSIGNED');
    expect(report.step10RetryRecoveryBedAssignment.result.kind).toBe('ASSIGNED');
    expect(report.step11ExhaustedRetriesBedAssignment.result.kind).toBe('PENDING_BOX');
  });

  it('maneja errores de contrato, idempotencia y rutas desconocidas en el servidor de demo', async () => {
    const server = await startScriptedDemoBedsServer({ failuresBeforeSuccess: 0 });
    try {
      const notFound = await fetch(`${server.baseUrl}/ruta-inexistente`);
      expect(notFound.status).toBe(404);

      const badJson = await fetch(`${server.baseUrl}/asignar`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{malformed',
      });
      expect(badJson.status).toBe(400);

      const invalidPayload = await fetch(`${server.baseUrl}/asignar`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ paciente_id: '' }),
      });
      expect(invalidPayload.status).toBe(400);

      const first = await fetch(`${server.baseUrl}/asignar`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ paciente_id: 'PAC-U1', clave: 'asignacion-PAC-U1' }),
      });
      expect(first.status).toBe(200);
      const firstBody = (await first.json()) as { paciente_id: string; box: string };

      const replaySameKey = await fetch(`${server.baseUrl}/asignar`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ paciente_id: 'PAC-U1', clave: 'asignacion-PAC-U1' }),
      });
      expect(replaySameKey.status).toBe(200);
      expect(await replaySameKey.json()).toEqual(firstBody);

      const keyConflict = await fetch(`${server.baseUrl}/asignar`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ paciente_id: 'PAC-U2', clave: 'asignacion-PAC-U1' }),
      });
      expect(keyConflict.status).toBe(409);

      const patientConflict = await fetch(`${server.baseUrl}/asignar`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ paciente_id: 'PAC-U1', clave: 'otra-clave' }),
      });
      expect(patientConflict.status).toBe(409);

      const statusResp = await fetch(`${server.baseUrl}/estado`);
      expect(statusResp.status).toBe(200);
      expect(await statusResp.json()).toEqual([firstBody]);
    } finally {
      await server.close();
    }
  });
});
