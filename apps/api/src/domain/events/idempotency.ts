/**
 * Clasificación de un `event_id` ya visto (R1 / CA3).
 * - `DUPLICATE`: mismo contenido canónico → se ignora sin efectos de negocio.
 * - `CONFLICT`: mismo `event_id` con contenido distinto → se rechaza e informa; nunca
 *   sobrescribe el primer evento aceptado.
 *
 * Las huellas se obtienen con `canonicalizeEmergencyEvent` (`@vitalflow/shared`).
 */
export type RepeatedEventClassification = 'DUPLICATE' | 'CONFLICT';

export function classifyRepeatedEvent(
  storedFingerprint: string,
  incomingFingerprint: string,
): RepeatedEventClassification {
  return storedFingerprint === incomingFingerprint ? 'DUPLICATE' : 'CONFLICT';
}
