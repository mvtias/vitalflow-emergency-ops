import type { AcceptanceExamples, TargetTimesConfig } from '@vitalflow/shared';
import { EscalationPolicy } from '../../domain/policies/escalation-policy';
import { TargetTimePolicy } from '../../domain/policies/target-time-policy';
import { at, syntheticRecord as rec } from '../../domain/testing/synthetic-events.fixture';
import { ClinicalTime } from '../../domain/value-objects/clinical-time';
import { InMemoryUnitOfWork } from '../../infrastructure/persistence/in-memory/in-memory-unit-of-work';
import { InMemoryWaitingEpisodesReader } from '../../infrastructure/persistence/in-memory/in-memory-waiting-episodes.reader';
import { compareReplay, goldenCasesFromAcceptanceExamples } from './golden-comparison';
import { ReplayToCutoffUseCase, type ReplayReport } from './replay-to-cutoff.use-case';

// Objetivos sintéticos: umbral de escalamiento C3 = 90, C4 = 180 minutos.
const targets = TargetTimePolicy.fromConfig({
  unidad: 'minutos',
  objetivo: { C1: 0, C2: 15, C3: 45, C4: 90, C5: 180 },
} as TargetTimesConfig);
const line = (record: unknown) => JSON.stringify(record);
const duplicated = rec.llegada('PAC-T09', '09:10');
const lines = [
  line(rec.llegada('PAC-T01', '07:00')),
  line(rec.triage('PAC-T01', '07:00', 4)),
  line(rec.llegada('PAC-T02', '09:30')),
  line(rec.triage('PAC-T02', '09:30', 3)), // 61 min en el corte: no escala
  line(duplicated),
  line(duplicated),
  line(rec.alta('PAC-T08', '09:20')),
];

async function reportAt(hhmm: string): Promise<ReplayReport> {
  const uow = new InMemoryUnitOfWork();
  return new ReplayToCutoffUseCase({
    unitOfWork: uow,
    reader: new InMemoryWaitingEpisodesReader(uow),
    targets,
    escalationPolicy: new EscalationPolicy(targets),
  }).execute(lines, { cutoff: ClinicalTime.parse(at(hhmm)) });
}

describe('compareReplay (VF-013)', () => {
  let report: ReplayReport;
  let reason: string;
  beforeAll(async () => {
    report = await reportAt('10:31');
    reason = report.queue.entries[0]?.escalation?.reason ?? '';
  });

  it('sin diferencias cuando la expectativa coincide', () => {
    expect(
      compareReplay(report, {
        received: 7,
        duplicatesIgnored: 1,
        rejectedEventIds: report.ingestion.rejectedEventIds,
        queue: {
          mode: 'EXACT',
          items: [
            { paciente_id: 'PAC-T01', categoria_efectiva: 3, escalada: true, motivo: reason },
            { paciente_id: 'PAC-T02', categoria_efectiva: 3, escalada: false },
          ],
        },
        alertTimestamps: [],
      }),
    ).toEqual([]);
    expect(reason).toContain('C4');
  });

  it('informa cada campo distinto', () => {
    const fields = compareReplay(report, {
      received: 8,
      duplicatesIgnored: 0,
      rejectedEventIds: ['EV-OTRO'],
      queue: { mode: 'EXACT', items: [] },
      alertTimestamps: [at('10:00')],
    }).map((d) => d.field);
    expect(fields).toEqual([
      'ingestion.received',
      'ingestion.duplicates',
      'ingestion.rejectedEventIds',
      'queue (EXACT)',
      'alerts',
    ]);
  });

  it('los rechazos se comparan como conjunto', () => {
    expect(
      compareReplay(report, { rejectedEventIds: [...report.ingestion.rejectedEventIds].reverse() }),
    ).toEqual([]);
  });

  it('RELATIVE_ORDER compara solo los pacientes nombrados, en el orden real', () => {
    expect(
      compareReplay(report, {
        queue: {
          mode: 'RELATIVE_ORDER',
          items: [{ paciente_id: 'PAC-T02', categoria_efectiva: 3, escalada: false }],
        },
      }),
    ).toEqual([]);
    const [difference] = compareReplay(report, {
      queue: {
        mode: 'RELATIVE_ORDER',
        items: [
          { paciente_id: 'PAC-T02', categoria_efectiva: 3, escalada: false },
          { paciente_id: 'PAC-T01', categoria_efectiva: 3, escalada: true },
        ],
      },
    });
    expect(difference?.field).toBe('queue (RELATIVE_ORDER)');
  });

  it('un motivo esperado distinto es una diferencia', () => {
    expect(
      compareReplay(report, {
        queue: {
          mode: 'RELATIVE_ORDER',
          items: [
            { paciente_id: 'PAC-T01', categoria_efectiva: 3, escalada: true, motivo: 'otro' },
          ],
        },
      }),
    ).toHaveLength(1);
  });

  it('un paciente esperado sin escalamiento real compara su motivo como null', () => {
    const [difference] = compareReplay(report, {
      queue: {
        mode: 'RELATIVE_ORDER',
        items: [{ paciente_id: 'PAC-T02', categoria_efectiva: 3, escalada: false, motivo: 'x' }],
      },
    });
    expect(difference?.actual).toEqual([
      { paciente_id: 'PAC-T02', categoria_efectiva: 3, escalada: false, motivo: null },
    ]);
  });

  it('un replay interrumpido siempre es una diferencia', () => {
    const aborted: ReplayReport = {
      ...report,
      ingestion: {
        ...report.ingestion,
        aborted: { stage: 'PROCESSING', lineNumber: 1, message: 'x' },
      },
    };
    expect(compareReplay(aborted, {}).map((d) => d.field)).toEqual(['ingestion.aborted']);
  });
});

describe('goldenCasesFromAcceptanceExamples (VF-013)', () => {
  // Ejemplo sintético con la forma del contrato; no son valores oficiales.
  const examples: AcceptanceExamples = {
    criterios_1_y_2: {
      corte: at('10:31'),
      cola_esperada: [{ paciente_id: 'PAC-T01', categoria_efectiva: 3, escalada: true }],
    },
    dia_completo: {
      fecha_referencia: '2030-01-15',
      corte: at('09:30'),
      eventos_hasta_el_corte: 7,
      duplicados_ignorados: 1,
      rechazados: ['EV-X'],
      cola_esperada: [],
      alertas_saturacion_a_lo_largo_del_dia: [],
    },
  };

  it('construye tres casos desde el contrato, sin valores fijos en el código', () => {
    const cases = goldenCasesFromAcceptanceExamples(examples);
    expect(cases.map((c) => c.name)).toEqual([
      'criterios_1_y_2',
      'dia_completo (corte)',
      'dia_completo (alertas)',
    ]);
    expect(cases[0]?.expectation.queue?.mode).toBe('RELATIVE_ORDER');
    expect(cases[1]?.expectation).toMatchObject({
      received: 7,
      duplicatesIgnored: 1,
      rejectedEventIds: ['EV-X'],
      queue: { mode: 'EXACT', items: [] },
    });
    expect(cases[1]?.target).toEqual({ cutoff: ClinicalTime.parse(at('09:30')) });
    expect(cases[2]?.target).toEqual({ cutoff: 'END_OF_STREAM' });
    expect(cases[2]?.expectation).toEqual({ alertTimestamps: [] });
  });
});
