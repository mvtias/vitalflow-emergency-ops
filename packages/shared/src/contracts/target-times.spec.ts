import { parseTargetTimesConfig } from './target-times';

// Valores sintéticos distintos de los oficiales: la prueba valida forma, no contenido.
const VALID = {
  unidad: 'minutos',
  objetivo: { C1: 1, C2: 5, C3: 30, C4: 90, C5: 200 },
  nota: 'fixture sintético',
};

function codes(input: unknown): string[] {
  const result = parseTargetTimesConfig(input);
  return result.ok ? [] : result.issues.map((issue) => `${issue.code}:${issue.field ?? '-'}`);
}

describe('Contrato de tiempos objetivo', () => {
  it('debe aceptar la forma oficial con las cinco categorías', () => {
    expect(parseTargetTimesConfig(VALID)).toEqual({ ok: true, value: VALID });
  });

  it('debe aceptar la ausencia de "nota" por ser informativa', () => {
    const { nota: _n, ...sinNota } = VALID;
    expect(parseTargetTimesConfig(sinNota)).toEqual({ ok: true, value: sinNota });
  });

  it('debe aceptar un objetivo de 0 minutos (atención inmediata)', () => {
    expect(codes({ ...VALID, objetivo: { ...VALID.objetivo, C1: 0 } })).toEqual([]);
  });

  it('debe rechazar valores que no son objeto', () => {
    expect(codes(null)).toEqual(['NOT_AN_OBJECT:-']);
  });

  it('debe exigir unidad y objetivo', () => {
    expect(codes({})).toEqual(['MISSING_FIELD:unidad', 'MISSING_FIELD:objetivo']);
  });

  it('debe rechazar tipos incorrectos', () => {
    expect(codes({ unidad: 5, objetivo: [], nota: 3 })).toEqual([
      'INVALID_TYPE:unidad',
      'INVALID_TYPE:nota',
      'INVALID_TYPE:objetivo',
    ]);
  });

  it('debe exigir las cinco categorías', () => {
    const { C3: _c3, ...sinC3 } = VALID.objetivo;
    expect(codes({ ...VALID, objetivo: sinC3 })).toEqual(['MISSING_FIELD:objetivo.C3']);
  });

  it.each([
    ['negativo', -1, 'INVALID_VALUE'],
    ['decimal', 10.5, 'INVALID_VALUE'],
    ['texto', '10', 'INVALID_TYPE'],
  ])('debe rechazar un objetivo %s', (_caso, value, code) => {
    expect(codes({ ...VALID, objetivo: { ...VALID.objetivo, C2: value } })).toEqual([
      `${code}:objetivo.C2`,
    ]);
  });

  it('debe rechazar categorías y campos desconocidos', () => {
    expect(codes({ ...VALID, extra: true, objetivo: { ...VALID.objetivo, C6: 300 } })).toEqual([
      'UNKNOWN_FIELD:extra',
      'UNKNOWN_FIELD:objetivo.C6',
    ]);
  });
});
