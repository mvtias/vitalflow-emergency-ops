import type { ClinicalTime } from '../../domain/value-objects/clinical-time';

/**
 * Reloj inyectable. Las reglas de dominio reciben el instante como parámetro; los casos de uso
 * lo obtienen de este puerto. Implementaciones: `ManualClock` (pruebas y replay determinista).
 * El reloj de sistema (con zona horaria configurada) llegará con el primer caso de uso en vivo.
 */
export interface Clock {
  now(): ClinicalTime;
}
