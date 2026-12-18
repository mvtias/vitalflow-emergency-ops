import type { ParseIssue } from '@vitalflow/shared';
import type { DomainErrorCode } from '../../domain/errors';
import type { OperationalRulesOutcome } from '../alerts/operational-rules';
import type { StateTransition } from '../../domain/patient/patient-episode';
import type { EventId, PatientId } from '../../domain/value-objects/identifiers';

/**
 * Resultado explícito del procesamiento de un evento (VF-003).
 *
 * - `ACCEPTED`: el evento cambió el estado del episodio.
 * - `DUPLICATE`: `event_id` ya procesado con el mismo contenido; sin efectos de negocio.
 * - `CONFLICT`: `event_id` ya procesado con contenido distinto; se rechaza, prevalece el primero.
 * - `REJECTED_STRUCTURAL`: no cumple el contrato de eventos; nada se aplica ni se indexa.
 * - `REJECTED_STATE`: cumple el contrato pero viola el ciclo de vida o la cronología del episodio.
 */
export type EventProcessingResult =
  | {
      readonly outcome: 'ACCEPTED';
      readonly eventId: EventId;
      readonly patientId: PatientId;
      readonly transition: StateTransition;
      /** Reglas operacionales evaluadas tras aceptar (VF-008); `null` si el motor no las aplica. */
      readonly operational: OperationalRulesOutcome | null;
    }
  | {
      readonly outcome: 'DUPLICATE' | 'CONFLICT';
      readonly eventId: EventId;
      readonly patientId: PatientId;
    }
  | {
      readonly outcome: 'REJECTED_STRUCTURAL';
      /** `event_id` tal como llegó, si era texto; no se usa como clave de idempotencia. */
      readonly rawEventId: string | null;
      readonly issues: readonly ParseIssue[];
    }
  | {
      readonly outcome: 'REJECTED_STATE';
      readonly eventId: EventId;
      readonly patientId: PatientId;
      readonly code: DomainErrorCode;
      readonly message: string;
    };

export type EventOutcome = EventProcessingResult['outcome'];
