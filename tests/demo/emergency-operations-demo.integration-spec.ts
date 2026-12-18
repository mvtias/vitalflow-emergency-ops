import {
  executeEmergencyOperationsDemoCli,
  formatDemoReportText,
  parseDemoCliArgs,
} from '../../apps/api/src/infrastructure/demo/emergency-operations-demo.cli';

describe('Demo técnica determinista de operaciones de urgencia (VF-022)', () => {
  it('ejecuta el flujo extremo a extremo sobre HTTP real en loopback y valida los 14 pasos', async () => {
    const first = await executeEmergencyOperationsDemoCli();
    const second = await executeEmergencyOperationsDemoCli();

    // Determinismo estructural entre ejecuciones independientes (ignorando duraciones HTTP en ms)
    expect(first.step3InitialQueue).toEqual(second.step3InitialQueue);
    expect(first.step5Escalations).toEqual(second.step5Escalations);
    expect(first.step6EscalationReason).toEqual(second.step6EscalationReason);
    expect(first.step13SaturationAlert).toEqual(second.step13SaturationAlert);
    expect(first.step14Summary.auditCountsByKind).toEqual(second.step14Summary.auditCountsByKind);

    // Verificación de los 14 pasos en salida legible
    const rendered = formatDemoReportText(first);
    for (let step = 1; step <= 14; step += 1) {
      expect(rendered).toContain(`[${String(step)}]`);
    }
    expect(rendered).toContain('escalada de C4 a C3: espera 245 min > 2 x 120 min');
    expect(rendered).toContain('PENDING_BOX');
    expect(rendered).toContain('2030-05-10T12:22');
  });

  it('interpreta el flag --json del CLI', () => {
    expect(parseDemoCliArgs([])).toEqual({ json: false });
    expect(parseDemoCliArgs(['--json'])).toEqual({ json: true });
  });
});
