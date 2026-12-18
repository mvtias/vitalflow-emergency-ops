import { parseAcceptanceExamples } from './acceptance-examples';

// Estructura sintética con la forma oficial; los valores no provienen del archivo oficial.
function buildExamples() {
  return {
    criterios_1_y_2: {
      corte: '2030-01-15T10:00',
      nota: 'sintético',
      cola_esperada: [
        { paciente_id: 'PAC-T02', categoria_efectiva: 2, escalada: false, motivo: null },
        {
          paciente_id: 'PAC-T01',
          categoria_efectiva: 3,
          escalada: true,
          motivo: 'motivo sintético',
        },
      ],
    },
    dia_completo: {
      fecha_referencia: '2030-01-15',
      corte: '2030-01-15T12:00',
      eventos_hasta_el_corte: 10,
      duplicados_ignorados: 1,
      rechazados: ['EV-T099'],
      cola_esperada: [{ paciente_id: 'PAC-T03', categoria_efectiva: 5, escalada: false }],
      alertas_saturacion_a_lo_largo_del_dia: ['2030-01-15T09:00'],
    },
  };
}

function fields(input: unknown): string[] {
  const result = parseAcceptanceExamples(input);
  return result.ok ? [] : result.issues.map((issue) => `${issue.code}:${issue.field ?? '-'}`);
}

describe('Forma de los ejemplos de aceptación', () => {
  it('debe aceptar la estructura oficial con motivo opcional', () => {
    const examples = buildExamples();
    expect(parseAcceptanceExamples(examples)).toEqual({ ok: true, value: examples });
  });

  it('debe rechazar documentos que no son objeto', () => {
    expect(fields([])).toEqual(['NOT_AN_OBJECT:-']);
  });

  it('debe exigir ambos bloques', () => {
    expect(fields({})).toEqual(['MISSING_FIELD:criterios_1_y_2', 'MISSING_FIELD:dia_completo']);
    expect(fields({ criterios_1_y_2: [], dia_completo: 'x' })).toEqual([
      'INVALID_TYPE:criterios_1_y_2',
      'INVALID_TYPE:dia_completo',
    ]);
  });

  it('debe validar contadores, cortes, listas y cola', () => {
    const examples = buildExamples();
    const broken = {
      criterios_1_y_2: { ...examples.criterios_1_y_2, corte: '10:00', cola_esperada: 'x' },
      dia_completo: {
        ...examples.dia_completo,
        fecha_referencia: 20300115,
        eventos_hasta_el_corte: -1,
        duplicados_ignorados: undefined,
        rechazados: [1],
        cola_esperada: [{ paciente_id: 'PAC-T03', categoria_efectiva: 7, escalada: false }],
        alertas_saturacion_a_lo_largo_del_dia: ['09:00'],
      },
    };
    expect(fields(broken)).toEqual([
      'INVALID_VALUE:criterios_1_y_2.corte',
      'INVALID_TYPE:criterios_1_y_2.cola_esperada',
      'INVALID_TYPE:dia_completo.fecha_referencia',
      'INVALID_VALUE:dia_completo.eventos_hasta_el_corte',
      'MISSING_FIELD:dia_completo.duplicados_ignorados',
      'INVALID_VALUE:dia_completo.rechazados',
      'INVALID_VALUE:dia_completo.cola_esperada[0]',
      'INVALID_VALUE:dia_completo.alertas_saturacion_a_lo_largo_del_dia',
    ]);
  });

  it('debe rechazar un motivo no textual', () => {
    const examples = buildExamples();
    const item = { paciente_id: 'PAC-T01', categoria_efectiva: 3, escalada: true, motivo: 5 };
    expect(
      fields({
        ...examples,
        criterios_1_y_2: { ...examples.criterios_1_y_2, cola_esperada: [item] },
      }),
    ).toEqual(['INVALID_VALUE:criterios_1_y_2.cola_esperada[0]']);
  });
});

describe('Rigor de los ejemplos de aceptación (M2, VF-015)', () => {
  it('rechaza campos fuera del contrato en cada nivel', () => {
    const examples = buildExamples();
    expect(
      fields({
        ...examples,
        extra: 1,
        criterios_1_y_2: { ...examples.criterios_1_y_2, otro: true },
        dia_completo: {
          ...examples.dia_completo,
          cola_esperada: [{ ...examples.dia_completo.cola_esperada[0], espera: 5 }],
        },
      }),
    ).toEqual([
      'UNKNOWN_FIELD:extra',
      'UNKNOWN_FIELD:criterios_1_y_2.otro',
      'UNKNOWN_FIELD:dia_completo.cola_esperada[0].espera',
    ]);
  });

  it('rechaza una nota que no es texto', () => {
    const examples = buildExamples();
    expect(fields({ ...examples, dia_completo: { ...examples.dia_completo, nota: 3 } })).toEqual([
      'INVALID_TYPE:dia_completo.nota',
    ]);
  });

  it('devuelve una copia normalizada, independiente de la entrada', () => {
    const examples = buildExamples();
    const result = parseAcceptanceExamples(examples);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value).not.toBe(examples);
    expect(result.value.dia_completo.rechazados).not.toBe(examples.dia_completo.rechazados);
    examples.dia_completo.rechazados.push('EV-MUTADO');
    examples.criterios_1_y_2.cola_esperada[0]!.escalada = true;
    expect(result.value.dia_completo.rechazados).toEqual(['EV-T099']);
    expect(result.value.criterios_1_y_2.cola_esperada[0]?.escalada).toBe(false);
  });

  it('omite los opcionales ausentes sin inventarlos', () => {
    const { nota: _nota, ...criterios } = buildExamples().criterios_1_y_2;
    const examples = { ...buildExamples(), criterios_1_y_2: criterios };
    const result = parseAcceptanceExamples(examples);
    expect(result.ok && 'nota' in result.value.criterios_1_y_2).toBe(false);
    expect(result.ok && 'motivo' in result.value.dia_completo.cola_esperada[0]!).toBe(false);
  });
});

it('conserva la nota del día completo cuando viene (M2)', () => {
  const examples = buildExamples();
  const result = parseAcceptanceExamples({
    ...examples,
    dia_completo: { ...examples.dia_completo, nota: 'sintética' },
  });
  expect(result.ok && result.value.dia_completo.nota).toBe('sintética');
});
