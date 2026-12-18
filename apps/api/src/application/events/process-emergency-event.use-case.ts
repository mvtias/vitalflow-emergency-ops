import {
  canonicalizeEmergencyEvent,
  isPlainObject,
  parseEmergencyEvent,
  parseEmergencyEventLine,
  type EmergencyEventRecord,
  type ParseIssue,
} from '@vitalflow/shared';
import { DomainError } from '../../domain/errors';
import { toEmergencyEvent, type EmergencyEvent } from '../../domain/events/emergency-event';
import { classifyRepeatedEvent } from '../../domain/events/idempotency';
import { PatientEpisode, type StateTransition } from '../../domain/patient/patient-episode';
import type { OperationalRules } from '../alerts/operational-rules';
import type { AuditEntry } from '../ports/audit-log.port';
import type { Clock } from '../ports/clock.port';
import {
  NOOP_METRICS_SINK,
  emitMetricSafely,
  type OperationalMetricsSink,
} from '../ports/operational-metrics.port';
import type { ProcessedEventEntry } from '../ports/processed-event-store.port';
import type { TransactionalPorts, UnitOfWork } from '../ports/unit-of-work.port';
import type { EventProcessingResult } from './event-processing-result';

/** Decisión de dominio calculada en memoria, antes de confirmar nada. */
type Decision =
  | {
      readonly kind: 'accept';
      readonly episode: PatientEpisode;
      readonly transition: StateTransition;
    }
  | { readonly kind: 'reject'; readonly error: DomainError };

/**
 * Caso de uso: procesar un evento de urgencia (VF-003).
 *
 * Orquesta contratos, dominio y puertos sin duplicar reglas: el contrato valida la estructura,
 * `PatientEpisode` decide la transición y los puertos registran el resultado. Todo efecto de un
 * evento (registro de idempotencia, episodio y auditoría) ocurre dentro de una única unidad de
 * trabajo; si un puerto falla, la excepción se propaga y la unidad de trabajo no confirma nada.
 *
 * Con `OperationalRules` (VF-008), tras cada evento **aceptado** y en la misma transacción se
 * aplican los escalamientos vigentes y la regla de saturación en la hora del evento. Duplicados,
 * conflictos y rechazos no evalúan reglas (Q28).
 */
export class ProcessEmergencyEventUseCase {
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly clock: Clock,
    private readonly rules: OperationalRules | null = null,
    private readonly metrics: OperationalMetricsSink = NOOP_METRICS_SINK,
  ) {}

  /** Procesa una línea JSONL. */
  async processLine(line: string): Promise<EventProcessingResult> {
    const parsed = parseEmergencyEventLine(line);
    const result = parsed.ok
      ? await this.processValid(parsed.value)
      : await this.rejectStructural(rawEventIdOfLine(line), parsed.issues);
    this.emitPostCommitMetrics(result);
    return result;
  }

  /** Procesa un evento ya deserializado (p. ej. un cuerpo HTTP futuro). */
  async processRecord(input: unknown): Promise<EventProcessingResult> {
    const parsed = parseEmergencyEvent(input);
    const result = parsed.ok
      ? await this.processValid(parsed.value)
      : await this.rejectStructural(rawEventIdOf(input), parsed.issues);
    this.emitPostCommitMetrics(result);
    return result;
  }

  private emitPostCommitMetrics(result: EventProcessingResult): void {
    emitMetricSafely(this.metrics, { kind: 'EVENT_PROCESSED', outcome: result.outcome });
    if (result.outcome !== 'ACCEPTED' || result.operational?.kind !== 'EVALUATED') {
      return;
    }
    if (result.operational.escalated.length > 0) {
      emitMetricSafely(this.metrics, {
        kind: 'ESCALATIONS_APPLIED',
        at: result.operational.at.toString(),
        count: result.operational.escalated.length,
      });
    }
    if (result.operational.saturation.kind === 'ALERT') {
      emitMetricSafely(this.metrics, {
        kind: 'SATURATION_ALERT_EMITTED',
        at: result.operational.saturation.alert.at.toString(),
        waitingC3Count: result.operational.saturation.alert.waitingCount,
      });
    }
  }

  private processValid(record: EmergencyEventRecord): Promise<EventProcessingResult> {
    const event = toEmergencyEvent(record);
    const fingerprint = canonicalizeEmergencyEvent(record);
    return this.unitOfWork.run(async (ports) => {
      const repeated = await this.classifyIfSeen(ports, event, fingerprint);
      if (repeated !== null) {
        return repeated;
      }

      // Q33 (VF-011): con reglas operacionales, el bloqueo de evaluación va antes de la fila del
      // episodio; la lectura posterior ve el estado confirmado por el evento anterior.
      await this.rules?.serialize(ports);
      const decision = decide(event, await ports.episodes.findByPatientId(event.patientId));
      const inserted = await ports.processedEvents.insertIfAbsent(
        processedEntry(event, fingerprint, decision),
      );
      if (inserted === 'ALREADY_EXISTS') {
        // Otro proceso registró el mismo event_id entre la lectura y la inserción:
        // se descarta la decisión en memoria y se reclasifica contra lo ya registrado.
        const raced = await this.classifyIfSeen(ports, event, fingerprint);
        if (raced === null) {
          throw new Error(
            `El almacén informó ${event.eventId} como existente pero no lo encuentra.`,
          );
        }
        return raced;
      }

      if (decision.kind === 'reject') {
        await ports.audit.append(
          this.auditEntry(event, 'EVENT_REJECTED', decision.error.message, {
            code: decision.error.code,
            eventType: event.type,
            occurredAt: event.occurredAt.toString(),
          }),
        );
        return {
          outcome: 'REJECTED_STATE',
          eventId: event.eventId,
          patientId: event.patientId,
          code: decision.error.code,
          message: decision.error.message,
        };
      }

      await ports.episodes.save(decision.episode);
      const { transition } = decision;
      await ports.audit.append(
        this.auditEntry(
          event,
          'STATE_CHANGED',
          `Evento "${event.type}" aceptado: ${transition.from ?? 'SIN_EPISODIO'} → ${transition.to}.`,
          {
            eventType: event.type,
            from: transition.from,
            to: transition.to,
            occurredAt: event.occurredAt.toString(),
          },
        ),
      );
      const operational =
        this.rules === null
          ? null
          : await this.rules.applyAt(ports, event.occurredAt, event.eventId);
      return {
        outcome: 'ACCEPTED',
        eventId: event.eventId,
        patientId: event.patientId,
        transition,
        operational,
      };
    });
  }

  private async classifyIfSeen(
    ports: TransactionalPorts,
    event: EmergencyEvent,
    fingerprint: string,
  ): Promise<EventProcessingResult | null> {
    const stored = await ports.processedEvents.findById(event.eventId);
    if (stored === null) {
      return null;
    }
    const outcome = classifyRepeatedEvent(stored.fingerprint, fingerprint);
    await ports.audit.append(
      outcome === 'DUPLICATE'
        ? this.auditEntry(
            event,
            'EVENT_DUPLICATE_IGNORED',
            `Evento ${event.eventId} repetido con idéntico contenido: se ignora sin efectos.`,
            { firstOutcome: stored.outcome },
          )
        : this.auditEntry(
            event,
            'EVENT_ID_CONFLICT',
            `Evento ${event.eventId} repetido con contenido distinto: se rechaza; prevalece el primero.`,
            { firstOutcome: stored.outcome },
          ),
    );
    return { outcome, eventId: event.eventId, patientId: event.patientId };
  }

  private rejectStructural(
    rawEventId: string | null,
    issues: readonly ParseIssue[],
  ): Promise<EventProcessingResult> {
    return this.unitOfWork.run(async (ports) => {
      await ports.audit.append({
        kind: 'EVENT_REJECTED',
        at: this.clock.now(),
        patientId: null,
        eventId: null,
        reason: 'Evento rechazado: no cumple el contrato de eventos.',
        details: {
          code: 'STRUCTURAL',
          rawEventId,
          issues: issues.map((issue) => `${issue.code}:${issue.field ?? '-'}`).join(','),
        },
      });
      return { outcome: 'REJECTED_STRUCTURAL', rawEventId, issues };
    });
  }

  private auditEntry(
    event: EmergencyEvent,
    kind: AuditEntry['kind'],
    reason: string,
    details: AuditEntry['details'],
  ): AuditEntry {
    return {
      kind,
      at: this.clock.now(),
      patientId: event.patientId,
      eventId: event.eventId,
      reason,
      details,
    };
  }
}

/** Aplica el evento a una copia de trabajo del episodio. Solo errores de dominio son rechazos. */
function decide(event: EmergencyEvent, current: PatientEpisode | null): Decision {
  try {
    if (current === null) {
      const { episode, transition } = PatientEpisode.start(event);
      return { kind: 'accept', episode, transition };
    }
    const transition = current.apply(event);
    return { kind: 'accept', episode: current, transition };
  } catch (error) {
    if (error instanceof DomainError) {
      return { kind: 'reject', error };
    }
    throw error;
  }
}

function processedEntry(
  event: EmergencyEvent,
  fingerprint: string,
  decision: Decision,
): ProcessedEventEntry {
  return {
    eventId: event.eventId,
    patientId: event.patientId,
    occurredAt: event.occurredAt,
    fingerprint,
    outcome: decision.kind === 'accept' ? 'ACCEPTED' : 'REJECTED',
    rejectionCode: decision.kind === 'accept' ? null : decision.error.code,
  };
}

const MAX_RAW_ID_LENGTH = 64;

function rawEventIdOf(input: unknown): string | null {
  if (!isPlainObject(input) || typeof input['event_id'] !== 'string') {
    return null;
  }
  return input['event_id'].slice(0, MAX_RAW_ID_LENGTH);
}

function rawEventIdOfLine(line: string): string | null {
  try {
    return rawEventIdOf(JSON.parse(line));
  } catch {
    return null;
  }
}
