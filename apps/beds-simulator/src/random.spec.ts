import { createSeededRandom, hashSeedToUint32 } from './random';

describe('Generador pseudoaleatorio determinista (random)', () => {
  it('reproduce exactamente la misma secuencia para la misma semilla textual o numérica', () => {
    const a = createSeededRandom('semilla-vf-009');
    const b = createSeededRandom('semilla-vf-009');

    const seqA = Array.from({ length: 20 }, () => a.next());
    const seqB = Array.from({ length: 20 }, () => b.next());

    expect(seqA).toEqual(seqB);

    const numA = createSeededRandom(20261216);
    const numB = createSeededRandom(20261216);
    expect(Array.from({ length: 10 }, () => numA.next())).toEqual(
      Array.from({ length: 10 }, () => numB.next()),
    );
  });

  it('produce secuencias distintas para semillas distintas y valores siempre en [0, 1)', () => {
    const first = createSeededRandom('seed-a');
    const second = createSeededRandom('seed-b');

    const valuesA = Array.from({ length: 50 }, () => first.next());
    const valuesB = Array.from({ length: 50 }, () => second.next());

    expect(valuesA).not.toEqual(valuesB);
    for (const v of [...valuesA, ...valuesB]) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('normaliza semillas finitas y no finitas a uint32 determinista', () => {
    expect(hashSeedToUint32(42)).toBe(42);
    expect(hashSeedToUint32(-1)).toBe(0xffffffff);
    expect(hashSeedToUint32('abc')).toBe(hashSeedToUint32('abc'));
    expect(hashSeedToUint32(Number.NaN)).toBe(hashSeedToUint32('NaN'));
  });
});
