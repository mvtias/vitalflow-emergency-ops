import type { TargetTimesConfig } from '@vitalflow/shared';
import { EscalationPolicy } from '../../domain/policies/escalation-policy';
import { TargetTimePolicy } from '../../domain/policies/target-time-policy';
import { at, syntheticRecord as rec } from '../../domain/testing/synthetic-events.fixture';
import { ClinicalTime } from '../../domain/value-objects/clinical-time';
import { InMemoryUnitOfWork } from '../../infrastructure/persistence/in-memory/in-memory-unit-of-work';
import { InMemoryWaitingEpisodesReader } from '../../infrastructure/persistence/in-memory/in-memory-waiting-episodes.reader';
import type { UnitOfWork } from '../ports/unit-of-work.port';
import {
  ReplayToCutoffUseCase,
  latestEventTime,
  selectUpToCutoff,
  type ReplayMode,
  type ReplayTarget,
} from './replay-to-cutoff.use-case';

// Objetivos sintéticos: umbral de escalamiento C3 = 90, C4 = 180 minutos.
const targets = TargetTimePolicy.fromConfig({
  unidad: 'minutos',
  objetivo: { C1: 0, C2: 15, C3: 45, C4: 90, C5: 180 },
} as TargetTimesConfig);
const cut = (hhmm: string): ReplayTarget => ({ cutoff: ClinicalTime.parse(at(hhmm)) });
const line = (record: unknown) => JSON.stringify(record);

function replayer(uow: UnitOfWork = new InMemoryUnitOfWork()) {
  const memory = uow instanceof InMemoryUnitOfWork ? uow : new InMemoryUnitOfWork();
  return new ReplayToCutoffUseCase({
    unitOfWork: uow,
    reader: new InMemoryWaitingEpisodesReader(memory),
    targets,
    escalationPolicy: new EscalationPolicy(targets),
  });
}
const replay = (lines: readonly string[], target: ReplayTarget, mode?: ReplayMode) =>
  replayer().execute(lines, target, mode);

const c4Waiting = rec.triage('PAC-T01', '07:00', 4);
const stream = [
  line(rec.llegada('PAC-T01', '07:00')),
  line(c4Waiting),
  line(c4Waiting), // duplicado
  line(rec.alta('PAC-T02', '07:30')), // alta sin episodio: rechazo de estado
  '{"event_id": "EV-ROTO"', // no interpretable
  line(rec.llegada('PAC-T03', '10:00')),
  line(rec.triage('PAC-T03', '10:00', 3)),
  line(rec.llegada('PAC-T04', '12:30')), // posterior a los cortes de prueba
];

describe('selectUpToCutoff / latestEventTime (VF-013)', () => {
  it('incluye eventos iguales al corte, excluye posteriores y conserva líneas no interpretables', () => {
    const selected = selectUpToCutoff(stream, ClinicalTime.parse(at('10:00')));
    expect(selected).toHaveLength(7);
    expect(selected).toContain('{"event_id": "EV-ROTO"');
    expect(selected.some((l) => l.includes('12:30'))).toBe(false);
  });

  it('la última hora válida ignora líneas no interpretables', () => {
    expect(latestEventTime(stream)?.toString()).toBe(at('12:30'));
    expect(latestEventTime(['no es json'])).toBeNull();
  });
});

describe('ReplayToCutoffUseCase (VF-013)', () => {
  it('reconstruye conteos, rechazos, escalamientos en el corte y cola en el corte', async () => {
    const report = await replay(stream, cut('10:31'));

    expect(report.evaluatedAt.toString()).toBe(at('10:31'));
    expect(report.ingestion).toMatchObject({
      selectedLines: 7,
      received: 7,
      accepted: 4,
      duplicates: 1,
      rejectedStructural: 1,
      rejectedState: 1,
      operationalSkips: 0,
      aborted: null,
    });
    expect(report.ingestion.rejectedEventIds).toHaveLength(1);
    // PAC-T01: 211 min > 180 en el corte; ningún evento posterior lo había escalado.
    expect(report.escalatedAtEvaluation).toEqual(['PAC-T01']);
    expect(
      report.queue.entries.map((e) => [e.patientId, e.effectiveCategory.value, e.escalated]),
    ).toEqual([
      ['PAC-T01', 3, true],
      ['PAC-T03', 3, false],
    ]);
    expect(report.queue.evaluatedAt.toString()).toBe(at('10:31'));
    expect(report.alerts).toEqual([]);
  });

  it('END_OF_STREAM procesa todo y evalúa en la última hora válida', async () => {
    const report = await replay(stream, { cutoff: 'END_OF_STREAM' });
    expect(report.evaluatedAt.toString()).toBe(at('12:30'));
    expect(report.ingestion.selectedLines).toBe(stream.length);
  });

  it('rechaza un stream sin eventos válidos', async () => {
    await expect(replay(['basura'], { cutoff: 'END_OF_STREAM' })).rejects.toThrow(RangeError);
  });

  it('el modo cronológico ordena por fecha_hora antes de procesar (Q15)', async () => {
    const outOfOrder = [
      line(rec.triage('PAC-T05', '08:05', 3)),
      line(rec.llegada('PAC-T05', '08:00')),
    ];
    const reception = await replay(outOfOrder, cut('09:00'), 'RECEPTION');
    const chronological = await replay(outOfOrder, cut('09:00'), 'CHRONOLOGICAL');

    expect(reception.mode).toBe('RECEPTION');
    expect(reception.ingestion.rejectedState).toBe(1);
    expect(chronological.mode).toBe('CHRONOLOGICAL');
    expect(chronological.ingestion.accepted).toBe(2);
    expect(chronological.queue.entries.map((e) => e.patientId)).toEqual(['PAC-T05']);
  });

  it('cuenta las evaluaciones operacionales omitidas por eventos tardíos (Q31)', async () => {
    const late = [
      line(rec.llegada('PAC-T06', '09:00')),
      line(rec.triage('PAC-T06', '09:00', 3)),
      line(rec.llegada('PAC-T07', '08:00')), // anterior al triage en espera
    ];
    const report = await replay(late, cut('09:30'));
    expect(report.ingestion.operationalSkips).toBe(1);
  });

  it('es determinista: dos replays independientes producen el mismo informe', async () => {
    const first = await replay(stream, cut('10:31'));
    const second = await replay(stream, cut('10:31'));
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });

  it('un replay interrumpido no evalúa ni proyecta y lo informa', async () => {
    const memory = new InMemoryUnitOfWork();
    let runs = 0;
    const failing: UnitOfWork = {
      run: (work) => {
        runs += 1;
        return runs === 2 ? Promise.reject(new Error('base no disponible')) : memory.run(work);
      },
    };
    const report = await replayer(failing).execute(stream, cut('10:31'));

    expect(report.ingestion.aborted).toMatchObject({ stage: 'PROCESSING', lineNumber: 2 });
    expect(report.escalatedAtEvaluation).toEqual([]);
    expect(report.queue.entries).toEqual([]);
  });
});
