import {
  canonicalizeEmergencyEvent,
  EVENT_TYPES,
  isEventType,
  parseEmergencyEvent,
  parseEmergencyEventLine,
  type EmergencyEventRecord,
} from './emergency-event';
import type { ParseIssue, ParseResult } from './parse-result';

// Fixtures sintéticos: imitan la forma oficial, no su contenido.
const ARRIVAL = {
  event_id: 'EV-T001',
  paciente_id: 'PAC-T01',
  tipo: 'llegada',
  fecha_hora: '2030-01-15T08:00',
};
const TRIAGE = { ...ARRIVAL, event_id: 'EV-T002', tipo: 'triage', categoria: 3 };
const CARE_START = { ...ARRIVAL, event_id: 'EV-T003', tipo: 'inicio_atencion', box: 'BOX-9' };

function issuesOf<T>(result: ParseResult<T>): readonly ParseIssue[] {
  if (result.ok) {
    throw new Error('Se esperaba un rechazo estructural');
  }
  return result.issues;
}

function codes<T>(result: ParseResult<T>): string[] {
  return issuesOf(result).map((issue) => `${issue.code}:${issue.field ?? '-'}`);
}

describe('Contrato de eventos de urgencia', () => {
  describe('eventos válidos', () => {
    it.each([
      ['llegada', ARRIVAL],
      ['triage', TRIAGE],
      ['inicio_atencion', CARE_START],
      ['alta', { ...ARRIVAL, event_id: 'EV-T004', tipo: 'alta' }],
      ['hospitalizacion', { ...ARRIVAL, event_id: 'EV-T005', tipo: 'hospitalizacion' }],
    ])('debe aceptar un evento "%s" con la forma oficial', (_tipo, input) => {
      const result = parseEmergencyEvent(input);
      expect(result).toEqual({ ok: true, value: input });
    });

    it.each([1, 2, 3, 4, 5])('debe aceptar la categoría de triage %i', (categoria) => {
      expect(parseEmergencyEvent({ ...TRIAGE, categoria }).ok).toBe(true);
    });

    it('no debe conservar referencias ni campos extra del objeto de entrada', () => {
      const result = parseEmergencyEvent(TRIAGE);
      expect(result.ok && Object.keys(result.value).sort()).toEqual([
        'categoria',
        'event_id',
        'fecha_hora',
        'paciente_id',
        'tipo',
      ]);
    });

    it('debe reconocer exactamente los cinco tipos oficiales', () => {
      expect(EVENT_TYPES).toEqual([
        'llegada',
        'triage',
        'inicio_atencion',
        'alta',
        'hospitalizacion',
      ]);
      expect(isEventType('egreso')).toBe(false);
    });
  });

  describe('errores estructurales', () => {
    it('debe rechazar valores que no son objeto', () => {
      expect(codes(parseEmergencyEvent(null))).toEqual(['NOT_AN_OBJECT:-']);
      expect(codes(parseEmergencyEvent([ARRIVAL]))).toEqual(['NOT_AN_OBJECT:-']);
      expect(codes(parseEmergencyEvent('llegada'))).toEqual(['NOT_AN_OBJECT:-']);
    });

    it('debe informar todos los campos obligatorios faltantes', () => {
      expect(codes(parseEmergencyEvent({}))).toEqual([
        'MISSING_FIELD:event_id',
        'MISSING_FIELD:paciente_id',
        'MISSING_FIELD:fecha_hora',
        'MISSING_FIELD:tipo',
      ]);
    });

    it('debe rechazar un tipo desconocido', () => {
      expect(codes(parseEmergencyEvent({ ...ARRIVAL, tipo: 'egreso' }))).toEqual([
        'INVALID_VALUE:tipo',
      ]);
    });

    it.each([0, 6, 2.5, -1])('debe rechazar la categoría fuera de rango %p', (categoria) => {
      expect(codes(parseEmergencyEvent({ ...TRIAGE, categoria }))).toEqual([
        'INVALID_VALUE:categoria',
      ]);
    });

    it('debe rechazar una categoría enviada como texto', () => {
      expect(codes(parseEmergencyEvent({ ...TRIAGE, categoria: '3' }))).toEqual([
        'INVALID_TYPE:categoria',
      ]);
    });

    it('debe exigir categoría en triage y box en inicio_atencion', () => {
      const { categoria: _c, ...triageSinCategoria } = TRIAGE;
      const { box: _b, ...inicioSinBox } = CARE_START;
      expect(codes(parseEmergencyEvent(triageSinCategoria))).toEqual(['MISSING_FIELD:categoria']);
      expect(codes(parseEmergencyEvent(inicioSinBox))).toEqual(['MISSING_FIELD:box']);
    });

    it('debe rechazar campos propios de otro tipo de evento', () => {
      expect(codes(parseEmergencyEvent({ ...ARRIVAL, categoria: 2 }))).toEqual([
        'FIELD_NOT_ALLOWED:categoria',
      ]);
      expect(codes(parseEmergencyEvent({ ...TRIAGE, box: 'BOX-1' }))).toEqual([
        'FIELD_NOT_ALLOWED:box',
      ]);
    });

    it('debe rechazar campos que no existen en el contrato oficial', () => {
      expect(codes(parseEmergencyEvent({ ...ARRIVAL, prioridad: 'alta' }))).toEqual([
        'UNKNOWN_FIELD:prioridad',
      ]);
    });

    it.each([
      ['sin minutos', '2030-01-15T08'],
      ['con segundos', '2030-01-15T08:00:00'],
      ['con zona horaria', '2030-01-15T08:00Z'],
      ['hora 24', '2030-01-15T24:00'],
      ['minuto 60', '2030-01-15T08:60'],
      ['día inexistente', '2030-02-30T08:00'],
      ['mes 13', '2030-13-01T08:00'],
      ['separador espacio', '2030-01-15 08:00'],
    ])('debe rechazar fecha_hora %s', (_caso, fecha_hora) => {
      expect(codes(parseEmergencyEvent({ ...ARRIVAL, fecha_hora }))).toEqual([
        'INVALID_VALUE:fecha_hora',
      ]);
    });

    it('debe rechazar fecha_hora no textual', () => {
      expect(codes(parseEmergencyEvent({ ...ARRIVAL, fecha_hora: 1700000000 }))).toEqual([
        'INVALID_TYPE:fecha_hora',
      ]);
    });

    it.each([
      ['vacío', ''],
      ['con espacios', 'PAC T01'],
      ['demasiado largo', 'P'.repeat(65)],
    ])('debe rechazar un paciente_id %s', (_caso, paciente_id) => {
      expect(codes(parseEmergencyEvent({ ...ARRIVAL, paciente_id }))).toEqual([
        'INVALID_VALUE:paciente_id',
      ]);
    });

    it('debe rechazar identificadores no textuales', () => {
      expect(codes(parseEmergencyEvent({ ...ARRIVAL, event_id: 17 }))).toEqual([
        'INVALID_TYPE:event_id',
      ]);
    });

    it('debe acumular varios problemas en una sola respuesta', () => {
      expect(
        codes(
          parseEmergencyEvent({
            event_id: '',
            paciente_id: 'PAC-T01',
            tipo: 'triage',
            fecha_hora: 'x',
            extra: 1,
          }),
        ),
      ).toEqual([
        'INVALID_VALUE:event_id',
        'INVALID_VALUE:fecha_hora',
        'UNKNOWN_FIELD:extra',
        'MISSING_FIELD:categoria',
      ]);
    });

    it('debe incluir un mensaje funcional en español', () => {
      const [issue] = issuesOf(parseEmergencyEvent({ ...ARRIVAL, tipo: 'egreso' }));
      expect(issue?.message).toContain('"tipo" debe ser uno de');
    });
  });

  describe('parsing de líneas JSONL', () => {
    it('debe parsear una línea válida', () => {
      expect(parseEmergencyEventLine(JSON.stringify(CARE_START))).toEqual({
        ok: true,
        value: CARE_START,
      });
    });

    it('debe tolerar espacios alrededor del JSON', () => {
      expect(parseEmergencyEventLine(`  ${JSON.stringify(ARRIVAL)}\r`).ok).toBe(true);
    });

    it('debe rechazar JSON mal formado como error estructural', () => {
      expect(codes(parseEmergencyEventLine('{"event_id": "EV-T001",'))).toEqual(['INVALID_JSON:-']);
    });
  });

  describe('forma canónica para idempotencia', () => {
    it('debe ser independiente del orden de los campos de entrada', () => {
      const reordered = {
        categoria: 3,
        fecha_hora: TRIAGE.fecha_hora,
        tipo: 'triage',
        paciente_id: 'PAC-T01',
        event_id: 'EV-T002',
      };
      const a = parseEmergencyEvent(TRIAGE);
      const b = parseEmergencyEvent(reordered);
      expect(a.ok && b.ok).toBe(true);
      if (a.ok && b.ok) {
        expect(canonicalizeEmergencyEvent(a.value)).toBe(canonicalizeEmergencyEvent(b.value));
      }
    });

    it('debe diferenciar un mismo event_id con contenido distinto', () => {
      const original: EmergencyEventRecord = {
        event_id: 'EV-T002',
        paciente_id: 'PAC-T01',
        tipo: 'triage',
        fecha_hora: '2030-01-15T08:00',
        categoria: 3,
      };
      const conflicting: EmergencyEventRecord = { ...original, categoria: 4 };
      expect(canonicalizeEmergencyEvent(original)).not.toBe(
        canonicalizeEmergencyEvent(conflicting),
      );
    });

    it('debe incluir el box en los eventos de inicio de atención', () => {
      const result = parseEmergencyEvent(CARE_START);
      expect(result.ok && canonicalizeEmergencyEvent(result.value)).toBe(
        '{"event_id":"EV-T003","paciente_id":"PAC-T01","tipo":"inicio_atencion","fecha_hora":"2030-01-15T08:00","box":"BOX-9"}',
      );
    });
  });
});
