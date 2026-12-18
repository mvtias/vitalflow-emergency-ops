import type { TargetTimesConfig } from '@vitalflow/shared';
import { EscalationPolicy } from '../../domain/policies/escalation-policy';
import { TargetTimePolicy } from '../../domain/policies/target-time-policy';
import { InMemoryUnitOfWork } from '../../infrastructure/persistence/in-memory/in-memory-unit-of-work';
import { InMemoryWaitingEpisodesReader } from '../../infrastructure/persistence/in-memory/in-memory-waiting-episodes.reader';
import { generateSyntheticFullDayStream, runReplayBenchmark } from './replay-benchmark';

const targets = TargetTimePolicy.fromConfig({
  unidad: 'minutos',
  objetivo: { C1: 0, C2: 15, C3: 45, C4: 90, C5: 180 },
} as TargetTimesConfig);

describe('replay-benchmark (VF-017)', () => {
  it('generateSyntheticFullDayStream es determinista, sin datos oficiales y cubre duplicados/rechazos', () => {
    const first = generateSyntheticFullDayStream(30);
    const second = generateSyntheticFullDayStream(30);
    expect(second).toEqual(first);
    expect(first.length).toBeGreaterThan(80);
    expect(first.every((line) => line.includes('2030-01-15'))).toBe(true);
    expect(() => generateSyntheticFullDayStream(0)).toThrow(RangeError);
  });

  it('runReplayBenchmark calcula min, mediana, p95, max, media y throughput con reloj inyectable', async () => {
    const lines = generateSyntheticFullDayStream(20);
    // 1 warmup (2 ticks) + 4 mediciones (8 ticks) con duraciones exactas: 20, 10, 40, 30 ms.
    const ticks = [0, 50, 100, 120, 200, 210, 300, 340, 400, 430];
    let idx = 0;
    let created = 0;
    let disposed = 0;

    const summary = await runReplayBenchmark({
      datasetLabel: 'synthetic-20',
      lines,
      warmupIterations: 1,
      measuredIterations: 4,
      nowMs: () => ticks[idx++]!,
      createDependencies: () => {
        created += 1;
        const uow = new InMemoryUnitOfWork();
        return {
          unitOfWork: uow,
          reader: new InMemoryWaitingEpisodesReader(uow),
          targets,
          escalationPolicy: new EscalationPolicy(targets),
        };
      },
      disposeDependencies: () => {
        disposed += 1;
      },
    });

    expect(created).toBe(5);
    expect(disposed).toBe(5);
    expect(summary.samplesMs).toEqual([20, 10, 40, 30]);
    expect(summary.minMs).toBe(10);
    expect(summary.medianMs).toBe(25);
    expect(summary.p95Ms).toBe(38.5);
    expect(summary.maxMs).toBe(40);
    expect(summary.meanMs).toBe(25);
    expect(summary.eventsPerSecond).toBe(Math.round(((lines.length * 1000) / 25) * 100) / 100);
    expect(summary.lastIngestion.duplicates).toBeGreaterThan(0);
    expect(summary.lastIngestion.rejectedState).toBe(1);
    expect(summary.queueLength).toBeGreaterThan(0);
  });

  it('valida parámetros inválidos de iteraciones', async () => {
    const lines = generateSyntheticFullDayStream(5);
    const makeDeps = () => {
      const uow = new InMemoryUnitOfWork();
      return {
        unitOfWork: uow,
        reader: new InMemoryWaitingEpisodesReader(uow),
        targets,
        escalationPolicy: new EscalationPolicy(targets),
      };
    };

    await expect(
      runReplayBenchmark({
        datasetLabel: 'bad',
        lines,
        warmupIterations: -1,
        measuredIterations: 1,
        createDependencies: makeDeps,
      }),
    ).rejects.toThrow(RangeError);

    await expect(
      runReplayBenchmark({
        datasetLabel: 'bad',
        lines,
        measuredIterations: 0,
        createDependencies: makeDeps,
      }),
    ).rejects.toThrow(RangeError);
  });
});
