/**
 * Fuente pseudoaleatoria determinista para el simulador de camas (VF-009).
 *
 * Permite repetir la misma secuencia de latencias y fallas HTTP 503 a partir de una semilla
 * configurable (`BEDS_SIMULATOR_SEED`) o inyectar secuencias exactas en pruebas automatizadas.
 */
export interface RandomSource {
  /** Devuelve un número en el intervalo semiabierto `[0, 1)`. */
  next(): number;
}

/**
 * Convierte una semilla numérica o textual en un entero sin signo de 32 bits (FNV-1a).
 * Garantiza determinismo entre ejecuciones, sistemas operativos y versiones de Node.js.
 */
export function hashSeedToUint32(seed: number | string): number {
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return seed >>> 0;
  }
  const text = String(seed);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Generador pseudoaleatorio determinista Mulberry32.
 * Rápido, sin estado global y reproducible a partir de cualquier semilla numérica o textual.
 */
export function createSeededRandom(seed: number | string): RandomSource {
  let state = hashSeedToUint32(seed);
  return {
    next(): number {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
  };
}
