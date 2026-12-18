import { boxId, patientId } from '../../domain/value-objects/identifiers';
import { HttpBedAssignmentGateway } from './http-bed-assignment.gateway';

function makeResponse(status: number, body: unknown, textOverride?: string): Response {
  const ok = status >= 200 && status < 300;
  return {
    status,
    ok,
    json: () => Promise.resolve(body),
    text: () =>
      textOverride !== undefined ? Promise.resolve(textOverride) : Promise.resolve(String(body)),
  } as unknown as Response;
}

describe('HttpBedAssignmentGateway (VF-018 cobertura unitaria)', () => {
  const patient = patientId('PAC-T01');

  it('asigna correctamente ante HTTP 200 válido y normaliza barra final de baseUrl', async () => {
    const fetchMock: jest.MockedFunction<typeof fetch> = jest.fn().mockResolvedValue(
      makeResponse(200, {
        paciente_id: 'PAC-T01',
        box: 'BOX-1',
      }),
    );
    const gateway = new HttpBedAssignmentGateway({
      baseUrl: 'http://127.0.0.1:3001///',
      fetchImpl: fetchMock,
    });

    const result = await gateway.requestAssignment(patient, 'key-1', 1000);
    expect(result).toEqual({ kind: 'ASSIGNED', box: boxId('BOX-1') });
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:3001/asignar',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('clasifica 503 como UNAVAILABLE, 409/400/500 como TRANSPORT_ERROR', async () => {
    const seq = [
      makeResponse(503, {}),
      makeResponse(409, '', 'conflicto de clave'),
      {
        status: 400,
        ok: false,
        text: () => Promise.reject(new Error('stream broken')),
      } as unknown as Response,
      makeResponse(500, {}),
    ];
    let idx = 0;
    const gateway = new HttpBedAssignmentGateway({
      baseUrl: 'http://127.0.0.1:3001',
      fetchImpl: () => Promise.resolve(seq[idx++]!),
    });

    expect(await gateway.requestAssignment(patient, 'k1', 1000)).toEqual({
      kind: 'UNAVAILABLE',
      httpStatus: 503,
    });
    expect(await gateway.requestAssignment(patient, 'k2', 1000)).toEqual({
      kind: 'TRANSPORT_ERROR',
      message: 'HTTP 409: conflicto de clave',
    });
    expect(await gateway.requestAssignment(patient, 'k3', 1000)).toEqual({
      kind: 'TRANSPORT_ERROR',
      message: 'HTTP 400: (sin cuerpo)',
    });
    expect(await gateway.requestAssignment(patient, 'k4', 1000)).toEqual({
      kind: 'TRANSPORT_ERROR',
      message: 'HTTP 500 inesperado en POST /asignar.',
    });
  });

  it('rechaza payloads 200 inválidos o de otro paciente como TRANSPORT_ERROR', async () => {
    const seq = [
      makeResponse(200, { unexpected: true }),
      makeResponse(200, { paciente_id: 'PAC-OTRO', box: 'BOX-2' }),
    ];
    let idx = 0;
    const gateway = new HttpBedAssignmentGateway({
      baseUrl: 'http://127.0.0.1:3001',
      fetchImpl: () => Promise.resolve(seq[idx++]!),
    });

    const invalid = await gateway.requestAssignment(patient, 'k1', 1000);
    expect(invalid.kind).toBe('TRANSPORT_ERROR');
    const wrongPatient = await gateway.requestAssignment(patient, 'k2', 1000);
    expect(wrongPatient).toEqual({
      kind: 'TRANSPORT_ERROR',
      message: 'La respuesta de asignación no corresponde al paciente solicitado.',
    });
  });

  it('clasifica AbortError como TIMEOUT y otros errores de red como TRANSPORT_ERROR', async () => {
    const abortErr = new Error('aborted');
    abortErr.name = 'AbortError';
    const seq: unknown[] = [abortErr, new Error('ECONNREFUSED'), 'string-error'];
    let idx = 0;
    const gateway = new HttpBedAssignmentGateway({
      baseUrl: 'http://127.0.0.1:3001',
      fetchImpl: () => Promise.reject(seq[idx++]),
    });

    expect(await gateway.requestAssignment(patient, 'k1', 1000)).toEqual({ kind: 'TIMEOUT' });
    expect(await gateway.requestAssignment(patient, 'k2', 1000)).toEqual({
      kind: 'TRANSPORT_ERROR',
      message: 'ECONNREFUSED',
    });
    expect(await gateway.requestAssignment(patient, 'k3', 1000)).toEqual({
      kind: 'TRANSPORT_ERROR',
      message: 'Error de transporte desconocido.',
    });
  });

  it('listAssignments valida respuesta, HTTP no-OK, esquema inválido y timeout', async () => {
    const abortErr = new DOMException('timeout', 'AbortError');
    const seq: Array<() => Promise<Response>> = [
      () => Promise.resolve(makeResponse(200, [{ paciente_id: 'PAC-T01', box: 'BOX-3' }])),
      () => Promise.resolve(makeResponse(503, {})),
      () => Promise.resolve(makeResponse(200, { notAnArray: true })),
      () => Promise.reject(abortErr),
      () => Promise.reject(new Error('network down')),
    ];
    let idx = 0;
    const gateway = new HttpBedAssignmentGateway({
      baseUrl: 'http://127.0.0.1:3001',
      listTimeoutMs: 250,
      fetchImpl: () => seq[idx++]!(),
    });

    expect(await gateway.listAssignments()).toEqual([
      { patientId: patientId('PAC-T01'), box: boxId('BOX-3') },
    ]);
    await expect(gateway.listAssignments()).rejects.toThrow(/HTTP 503/);
    await expect(gateway.listAssignments()).rejects.toThrow(/Estado de camas inválido/);
    await expect(gateway.listAssignments()).rejects.toThrow(/250 ms/);
    await expect(gateway.listAssignments()).rejects.toThrow(/network down/);
  });
});
