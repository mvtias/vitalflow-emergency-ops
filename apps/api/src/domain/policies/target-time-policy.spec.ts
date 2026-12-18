import { parseTargetTimesConfig, type TargetTimesConfig } from '@vitalflow/shared';
import { InvalidDurationError } from '../errors';
import { TriageCategory } from '../value-objects/triage-category';
import { TargetTimePolicy } from './target-time-policy';

// Configuración sintética (valores distintos a los oficiales, salvo C1 inmediato).
const SYNTHETIC_CONFIG: TargetTimesConfig = {
  unidad: 'minutos',
  objetivo: { C1: 0, C2: 7, C3: 45, C4: 100, C5: 200 },
};

const policy = TargetTimePolicy.fromConfig(SYNTHETIC_CONFIG);
const C = (value: number) => TriageCategory.of(value);

describe('Política de tiempos objetivo', () => {
  it('debe leer el objetivo de cada categoría desde la configuración', () => {
    expect([1, 2, 3, 4, 5].map((v) => policy.targetMinutesFor(C(v)))).toEqual([0, 7, 45, 100, 200]);
  });

  it('debe construirse desde la configuración validada por el contrato compartido', () => {
    const parsed = parseTargetTimesConfig(SYNTHETIC_CONFIG);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(TargetTimePolicy.fromConfig(parsed.value).targetMinutesFor(C(3))).toBe(45);
    }
  });

  it('no debe verse afectada si la configuración original cambia después', () => {
    const objetivo = { ...SYNTHETIC_CONFIG.objetivo };
    const local = TargetTimePolicy.fromConfig({ unidad: 'minutos', objetivo });
    objetivo.C3 = 999;
    expect(local.targetMinutesFor(C(3))).toBe(45);
  });

  describe('límites (R2)', () => {
    it('una espera anterior al límite no excede el objetivo', () => {
      expect(policy.isTargetExceeded(C(3), 44)).toBe(false);
    });

    it('una espera exactamente igual al objetivo no lo excede', () => {
      expect(policy.isTargetExceeded(C(3), 45)).toBe(false);
    });

    it('una espera un minuto mayor al objetivo lo excede', () => {
      expect(policy.isTargetExceeded(C(3), 46)).toBe(true);
    });

    it('C1 (inmediato) se excede con cualquier espera mayor a 0', () => {
      expect(policy.isTargetExceeded(C(1), 0)).toBe(false);
      expect(policy.isTargetExceeded(C(1), 1)).toBe(true);
    });

    it.each([-1, 1.5, Number.NaN])('debe rechazar la espera inválida %p', (minutes) => {
      expect(() => policy.isTargetExceeded(C(2), minutes)).toThrow(InvalidDurationError);
    });
  });
});
