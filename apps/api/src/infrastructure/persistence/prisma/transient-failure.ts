import { Prisma } from '@prisma/client';
import { ConcurrentBedAssignmentModificationError } from './prisma-bed-assignment.store';
import { ConcurrentEpisodeModificationError } from './prisma-patient-episode.repository';

/** SQLSTATE de PostgreSQL que indican que la transacción se abortó y puede repetirse. */
const RETRYABLE_SQLSTATES = new Set(['40001', '40P01']);

/**
 * Prisma 6 informa un interbloqueo o una falla de serialización dentro de una transacción
 * interactiva como `PrismaClientUnknownRequestError` cuyo mensaje incluye
 * `PostgresError { code: "40P01", ... }` (verificado contra PostgreSQL 16 en las pruebas de
 * integración de VF-011, que fallarían si el formato cambiara).
 */
const POSTGRES_ERROR_CODE = /PostgresError \{ code: "([0-9A-Z]{5})"/;

/**
 * Clasificador de fallas transitorias de la unidad de trabajo Prisma (VF-011, Q32).
 *
 * Transitorias: la transacción se revirtió por completo y repetirla desde cero es seguro.
 * - `ConcurrentEpisodeModificationError`: versión optimista vencida o creación concurrente del
 *   episodio (Q19).
 * - `ConcurrentBedAssignmentModificationError`: lo mismo para el registro de asignación de box
 *   (VF-021).
 * - `P2034`: conflicto de escritura o interbloqueo informado por Prisma.
 * - `P2010` (consulta SQL directa, p. ej. el bloqueo consultivo) con SQLSTATE 40001 o 40P01.
 * - Error desconocido de Prisma con SQLSTATE 40001 (serialización) o 40P01 (interbloqueo).
 *
 * No transitorias: todo lo demás, incluidos los tiempos de espera de la transacción (P2028) y las
 * fallas de conexión, porque el resultado del commit puede ser ambiguo; y las restricciones
 * violadas, que indican datos o código incorrectos. Se propagan sin reintentar.
 */
export function isTransientPersistenceFailure(error: unknown): boolean {
  if (
    error instanceof ConcurrentEpisodeModificationError ||
    error instanceof ConcurrentBedAssignmentModificationError
  ) {
    return true;
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2034') {
      return true;
    }
    return error.code === 'P2010' && isRetryableSqlState(error.meta?.['code']);
  }
  if (error instanceof Prisma.PrismaClientUnknownRequestError) {
    return isRetryableSqlState(POSTGRES_ERROR_CODE.exec(error.message)?.[1]);
  }
  return false;
}

function isRetryableSqlState(code: unknown): boolean {
  return typeof code === 'string' && RETRYABLE_SQLSTATES.has(code);
}
