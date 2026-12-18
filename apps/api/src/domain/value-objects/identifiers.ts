import { isValidIdentifier } from '@vitalflow/shared';
import { InvalidIdentifierError } from '../errors';

/**
 * Identificadores tipados (branded types): impiden pasar un `paciente_id` donde se espera
 * un `event_id` sin costo en tiempo de ejecución. Los valores oficiales se conservan tal cual.
 */
declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

export type EventId = Brand<string, 'EventId'>;
export type PatientId = Brand<string, 'PatientId'>;
export type BoxId = Brand<string, 'BoxId'>;

function assertIdentifier(kind: string, value: string): void {
  if (!isValidIdentifier(value)) {
    throw new InvalidIdentifierError(kind, value);
  }
}

export function eventId(value: string): EventId {
  assertIdentifier('evento', value);
  return value as EventId;
}

export function patientId(value: string): PatientId {
  assertIdentifier('paciente', value);
  return value as PatientId;
}

export function boxId(value: string): BoxId {
  assertIdentifier('box', value);
  return value as BoxId;
}
