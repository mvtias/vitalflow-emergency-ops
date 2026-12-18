import {
  applyConnectorOutcome,
  type BedAssignmentFailure,
  type ConnectorOutcome,
  type RecordedBedAssignment,
} from '../../domain/beds/bed-assignment-record';
import { bedAssignmentKeyFor } from '../../domain/beds/bed-assignment';
import type { PatientId } from '../../domain/value-objects/identifiers';
import type { AuditEntry } from '../ports/audit-log.port';
import type { BedAssignmentAttempt } from '../ports/bed-assignment.gateway.port';
import type { Clock } from '../ports/clock.port';
import type { UnitOfWork } from '../ports/unit-of-work.port';

/**
 * Registra el resultado de una ejecución del conector de camas (VF-021, R6 «falla registrada»).
 *
 * En **una** transacción, después de las llamadas HTTP (nunca dentro de ellas):
 * - una auditoría `BED_ASSIGNMENT_ATTEMPTED` por intento, con su resultado;
 * - `BED_ASSIGNMENT_SUCCEEDED` o `BED_ASSIGNMENT_PENDING` con el resultado final;
 * - el estado persistido de asignación de box del paciente (`BedAssignmentStore`).
 *
 * No toca el episodio clínico: un paciente pendiente de box sigue en `WAITING_CARE` y en la cola.
 * Las entradas solo llevan identificadores seudónimos (paciente, clave, box), sin payloads.
 */
export class BedAssignmentRecorder {
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly clock: Clock,
  ) {}

  record(
    patient: PatientId,
    attempts: readonly BedAssignmentAttempt[],
  ): Promise<RecordedBedAssignment> {
    const outcome = outcomeOf(attempts);
    const at = this.clock.now();
    const idempotencyKey = bedAssignmentKeyFor(patient);

    return this.unitOfWork.run(async (ports) => {
      const previous = await ports.bedAssignments.findByPatientId(patient);
      const decision = applyConnectorOutcome(previous, patient, outcome, at);

      for (const [index, attempt] of attempts.entries()) {
        await ports.audit.append({
          kind: 'BED_ASSIGNMENT_ATTEMPTED',
          at,
          patientId: patient,
          eventId: null,
          reason: `Intento ${String(index + 1)} de asignación de box: ${describeAttempt(attempt)}.`,
          details: {
            attempt: index + 1,
            outcome: attempt.kind,
            httpStatus: attempt.kind === 'UNAVAILABLE' ? attempt.httpStatus : null,
            idempotencyKey,
          },
        });
      }

      await ports.audit.append(
        finalEntry(patient, outcome, decision.record, decision.keptAssignment, at),
      );
      if (decision.changed) {
        await ports.bedAssignments.save(decision.record);
      }
      return decision.record;
    });
  }
}

/** Resultado final de una secuencia de intentos ya ejecutada (el último intento decide). */
function outcomeOf(attempts: readonly BedAssignmentAttempt[]): ConnectorOutcome {
  const last = attempts.at(-1);
  if (last === undefined) {
    throw new RangeError('No se registra una ejecución del conector sin intentos.');
  }
  if (last.kind === 'ASSIGNED') {
    return { kind: 'ASSIGNED', box: last.box, attempts: attempts.length };
  }
  return { kind: 'PENDING_BOX', lastFailure: failureOf(last), attempts: attempts.length };
}

function failureOf(
  attempt: Exclude<BedAssignmentAttempt, { kind: 'ASSIGNED' }>,
): BedAssignmentFailure {
  return attempt.kind;
}

function describeAttempt(attempt: BedAssignmentAttempt): string {
  switch (attempt.kind) {
    case 'ASSIGNED':
      return `box ${attempt.box} asignado`;
    case 'UNAVAILABLE':
      return `sistema de camas no disponible (HTTP ${String(attempt.httpStatus)})`;
    case 'TIMEOUT':
      return 'sin respuesta dentro del tiempo límite';
    case 'TRANSPORT_ERROR':
      return 'error de transporte o respuesta inválida';
  }
}

function finalEntry(
  patient: PatientId,
  outcome: ConnectorOutcome,
  record: RecordedBedAssignment,
  keptAssignment: boolean,
  at: AuditEntry['at'],
): AuditEntry {
  if (outcome.kind === 'ASSIGNED') {
    return {
      kind: 'BED_ASSIGNMENT_SUCCEEDED',
      at,
      patientId: patient,
      eventId: null,
      reason: `Box ${outcome.box} asignado por el sistema de camas en ${String(outcome.attempts)} intento(s).`,
      details: {
        box: outcome.box,
        attempts: outcome.attempts,
        source: 'CONNECTOR',
        idempotencyKey: record.idempotencyKey,
      },
    };
  }
  return {
    kind: 'BED_ASSIGNMENT_PENDING',
    at,
    patientId: patient,
    eventId: null,
    reason: keptAssignment
      ? `Los ${String(outcome.attempts)} intento(s) fallaron, pero el paciente ya tenía el box ${String(record.box)} asignado con la misma clave; se conserva.`
      : `Sin box tras ${String(outcome.attempts)} intento(s) (última falla: ${outcome.lastFailure}); el paciente queda pendiente de box y sigue en la cola.`,
    details: {
      attempts: outcome.attempts,
      lastFailure: outcome.lastFailure,
      recordedStatus: record.status,
      idempotencyKey: record.idempotencyKey,
    },
  };
}
