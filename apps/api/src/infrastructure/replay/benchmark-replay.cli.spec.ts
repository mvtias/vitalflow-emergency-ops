import { TriageCategory } from '../../domain/value-objects/triage-category';
import { loadBenchmarkDataset, parseBenchmarkCliArgs } from './benchmark-replay.cli';

describe('benchmark-replay.cli (VF-017)', () => {
  it('parseBenchmarkCliArgs aplica valores por defecto seguros y lee flags explícitos', () => {
    expect(parseBenchmarkCliArgs([])).toEqual({
      dataset: 'synthetic',
      storage: 'memory',
      mode: 'RECEPTION',
      iterations: 10,
      warmup: 2,
      patients: 100,
    });

    expect(
      parseBenchmarkCliArgs([
        '--dataset=official',
        '--storage=postgres',
        '--mode=CHRONOLOGICAL',
        '--iterations=4',
        '--warmup=1',
        '--patients=50',
      ]),
    ).toEqual({
      dataset: 'official',
      storage: 'postgres',
      mode: 'CHRONOLOGICAL',
      iterations: 4,
      warmup: 1,
      patients: 50,
    });
  });

  it('loadBenchmarkDataset genera el dataset sintético sin requerir archivos locales', () => {
    const loaded = loadBenchmarkDataset({
      dataset: 'synthetic',
      storage: 'memory',
      mode: 'RECEPTION',
      iterations: 2,
      warmup: 0,
      patients: 20,
    });

    expect(loaded.label).toBe('synthetic-20p (memory)');
    expect(loaded.lines.length).toBeGreaterThan(50);
    expect(loaded.targets.targetMinutesFor(TriageCategory.of(3))).toBe(45);
  });

  it('loadBenchmarkDataset informa error claro si falta el dataset oficial local', () => {
    const prev = process.env['VITALFLOW_OFFICIAL_DATA_DIR'];
    process.env['VITALFLOW_OFFICIAL_DATA_DIR'] = '__nonexistent_official_dir__';
    try {
      expect(() =>
        loadBenchmarkDataset({
          dataset: 'official',
          storage: 'memory',
          mode: 'RECEPTION',
          iterations: 1,
          warmup: 0,
          patients: 10,
        }),
      ).toThrow(/Dataset oficial no encontrado/);
    } finally {
      if (prev === undefined) {
        delete process.env['VITALFLOW_OFFICIAL_DATA_DIR'];
      } else {
        process.env['VITALFLOW_OFFICIAL_DATA_DIR'] = prev;
      }
    }
  });
});
