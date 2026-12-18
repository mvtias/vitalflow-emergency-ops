import { isTriageCategoryValue, type TriageCategoryValue } from '@vitalflow/shared';
import { InvalidCategoryError } from '../errors';

export type TriageCategoryLabel = `C${TriageCategoryValue}`;

/**
 * Categoría de triage C1 (mayor gravedad) a C5 (menor gravedad).
 * Un valor numérico menor significa mayor urgencia. Instancias únicas por valor (flyweight).
 */
export class TriageCategory {
  private static readonly instances = new Map<TriageCategoryValue, TriageCategory>();

  private constructor(readonly value: TriageCategoryValue) {}

  static of(value: number): TriageCategory {
    if (!isTriageCategoryValue(value)) {
      throw new InvalidCategoryError(`Categoría de triage inválida: ${value}. Debe ser 1 a 5.`);
    }
    let instance = TriageCategory.instances.get(value);
    if (instance === undefined) {
      instance = new TriageCategory(value);
      TriageCategory.instances.set(value, instance);
    }
    return instance;
  }

  get label(): TriageCategoryLabel {
    return `C${this.value}`;
  }

  isMoreUrgentThan(other: TriageCategory): boolean {
    return this.value < other.value;
  }

  /**
   * Categoría inmediatamente más urgente (C4 → C3). La elegibilidad para escalar
   * (solo C3, C4 y C5 según el enunciado) es una regla de VF-007, no de este value object.
   */
  oneStepMoreUrgent(): TriageCategory {
    if (this.value === 1) {
      throw new InvalidCategoryError('C1 es la categoría más urgente; no existe una superior.');
    }
    return TriageCategory.of(this.value - 1);
  }

  equals(other: TriageCategory): boolean {
    return this.value === other.value;
  }

  toString(): TriageCategoryLabel {
    return this.label;
  }
}
