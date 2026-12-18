import {
  BED_CONNECTOR_POLICY,
  BEDS_CONTRACT,
  parseAssignBedRequest,
  parseAssignBedResponse,
  parseBedsStatusResponse,
} from './beds';

function codes(result: {
  ok: boolean;
  issues?: readonly { code: string; field: string | null }[];
}) {
  return result.ok ? [] : (result.issues ?? []).map((i) => `${i.code}:${i.field ?? '-'}`);
}

describe('Contrato del sistema de camas simulado', () => {
  it('debe exponer los parámetros oficiales del contrato y del conector', () => {
    expect(BEDS_CONTRACT).toMatchObject({
      minLatencyMs: 0,
      maxLatencyMs: 6000,
      failureRate: 0.2,
      failureHttpStatus: 503,
      fastModeDivisor: 10,
    });
    expect(BED_CONNECTOR_POLICY).toEqual({ attemptTimeoutMs: 3000, maxRetries: 2 });
  });

  describe('POST /asignar', () => {
    it('debe aceptar una solicitud con paciente_id y clave', () => {
      const body = { paciente_id: 'PAC-T01', clave: 'asignacion-PAC-T01' };
      expect(parseAssignBedRequest(body)).toEqual({ ok: true, value: body });
    });

    it('debe rechazar una solicitud sin clave de idempotencia', () => {
      expect(codes(parseAssignBedRequest({ paciente_id: 'PAC-T01' }))).toEqual([
        'MISSING_FIELD:clave',
      ]);
    });

    it('debe rechazar campos ajenos al contrato', () => {
      expect(
        codes(parseAssignBedRequest({ paciente_id: 'PAC-T01', clave: 'k', box: 'BOX-1' })),
      ).toEqual(['UNKNOWN_FIELD:box']);
    });

    it('debe rechazar cuerpos que no son objeto', () => {
      expect(codes(parseAssignBedRequest('PAC-T01'))).toEqual(['NOT_AN_OBJECT:-']);
    });

    it('debe aceptar la respuesta exitosa con paciente_id y box', () => {
      const body = { paciente_id: 'PAC-T01', box: 'BOX-9' };
      expect(parseAssignBedResponse(body)).toEqual({ ok: true, value: body });
    });

    it('debe rechazar una respuesta sin box', () => {
      expect(codes(parseAssignBedResponse({ paciente_id: 'PAC-T01', box: '' }))).toEqual([
        'INVALID_VALUE:box',
      ]);
    });
  });

  describe('GET /estado', () => {
    it('debe aceptar una lista de asignaciones (incluida la lista vacía)', () => {
      const list = [
        { paciente_id: 'PAC-T01', box: 'BOX-9' },
        { paciente_id: 'PAC-T02', box: 'BOX-8' },
      ];
      expect(parseBedsStatusResponse(list)).toEqual({ ok: true, value: list });
      expect(parseBedsStatusResponse([])).toEqual({ ok: true, value: [] });
    });

    it('debe rechazar un estado que no es lista', () => {
      expect(codes(parseBedsStatusResponse({ asignaciones: [] }))).toEqual(['INVALID_TYPE:-']);
    });

    it('debe indicar la posición de cada asignación inválida', () => {
      expect(
        codes(
          parseBedsStatusResponse([
            { paciente_id: 'PAC-T01', box: 'BOX-9' },
            { paciente_id: 'PAC-T02' },
            3,
          ]),
        ),
      ).toEqual(['MISSING_FIELD:[1].box', 'NOT_AN_OBJECT:[2]']);
    });
  });
});
