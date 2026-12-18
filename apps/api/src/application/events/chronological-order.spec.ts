import { syntheticRecord as rec } from '../../domain/testing/synthetic-events.fixture';
import { planChronologicalOrder, type SourceLine } from './chronological-order';

const entries = (...lines: string[]): SourceLine[] =>
  lines.map((line, index) => ({ lineNumber: index + 1, line }));

describe('Plan de orden cronológico', () => {
  it('debe entregar un plan vacío para una fuente vacía', () => {
    expect(planChronologicalOrder([])).toEqual({
      ordered: [],
      evidence: { mode: 'CHRONOLOGICAL', processingOrder: [], movedLines: [], unkeyedLines: [] },
    });
  });

  it('no debe mover nada si la fuente ya está en orden cronológico', () => {
    const plan = planChronologicalOrder(
      entries(
        JSON.stringify(rec.llegada('PAC-T01', '08:00')),
        JSON.stringify(rec.llegada('PAC-T02', '08:00')),
        JSON.stringify(rec.llegada('PAC-T03', '08:01')),
      ),
    );
    expect(plan.evidence).toMatchObject({ processingOrder: [1, 2, 3], movedLines: [] });
  });

  it('debe conservar los números de línea originales, incluidas las líneas vacías omitidas', () => {
    const plan = planChronologicalOrder([
      { lineNumber: 3, line: JSON.stringify(rec.llegada('PAC-T01', '09:00')) },
      { lineNumber: 5, line: JSON.stringify(rec.llegada('PAC-T02', '08:00')) },
    ]);
    expect(plan.ordered.map((e) => e.lineNumber)).toEqual([5, 3]);
    expect(plan.evidence.movedLines).toEqual([3, 5]);
  });
});
