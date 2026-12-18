import { reconcilePendingAssignment } from '../../domain/beds/bed-assignment-record';
import type { BoxId, PatientId } from '../../domain/value-objects/identifiers';
import type { BedAssignmentGateway } from '../ports/bed-assignment.gateway.port';
import type { Clock } from '../ports/clock.port';
import type { UnitOfWork } from '../ports/unit-of-work.port';

export interface ReconciledAssignment {
  readonly patientId: PatientId;
  readonly box: BoxId;
}

/**
 * Reconciliación de pendientes de box con `GET /estado` (VF-021, Q34).
 *
 * Un timeout puede ocultar una asignación remota ya hecha (C3 de VF-010): si el sistema de camas
 * informa un box para un paciente registrado como `PENDING_BOX`, el registro pasa a `ASSIGNED` y se
 * audita `BED_ASSIGNMENT_SUCCEEDED` con `source = RECONCILIATION`. La consulta HTTP ocurre fuera de
 * la transacción; los registros se releen dentro de ella. Asignaciones remotas sin registro local
 * se ignoran (no se crean registros a partir del sistema externo).
 */
export class ReconcileBedAssignmentsUseCase {
  constructor(
    private readonly gateway: BedAssignmentGateway,
    private readonly unitOfWork: UnitOfWork,
    private readonly clock: Clock,
  ) {}

  async execute(): Promise<readonly ReconciledAssignment[]> {
    const remote = new Map(
      (await this.gateway.listAssignments()).map((a) => [a.patientId, a.box] as const),
    );
    const at = this.clock.now();

    return this.unitOfWork.run(async (ports) => {
      const reconciled: ReconciledAssignment[] = [];
      for (const pending of await ports.bedAssignments.findPending()) {
        const box = remote.get(pending.patientId);
        if (box === undefined) {
          continue;
        }
        const record = reconcilePendingAssignment(pending, box, at);
        await ports.bedAssignments.save(record);
        await ports.audit.append({
          kind: 'BED_ASSIGNMENT_SUCCEEDED',
          at,
          patientId: record.patientId,
          eventId: null,
          reason: `Box ${box} confirmado por reconciliación con el estado del sistema de camas; deja de estar pendiente de box.`,
          details: {
            box,
            attempts: record.attempts,
            source: 'RECONCILIATION',
            idempotencyKey: record.idempotencyKey,
          },
        });
        reconciled.push({ patientId: record.patientId, box });
      }
      return reconciled;
    });
  }
}
