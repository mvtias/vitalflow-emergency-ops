import { ClinicalTime } from '../value-objects/clinical-time';
import { boxId, patientId } from '../value-objects/identifiers';
import { BedAssignmentStatus, bedAssignmentKeyFor } from './bed-assignment';
import {
  InvalidBedAssignmentRecordError,
  applyConnectorOutcome,
  reconcilePendingAssignment,
  type RecordedBedAssignment,
} from './bed-assignment-record';

const patient = patientId('PAC-T301');
const at = ClinicalTime.parse('2030-01-15T10:00');
const later = ClinicalTime.parse('2030-01-15T10:30');

const pending: RecordedBedAssignment = {
  patientId: patient,
  idempotencyKey: bedAssignmentKeyFor(patient),
  attempts: 3,
  source: 'CONNECTOR',
  updatedAt: at,
  status: BedAssignmentStatus.PENDING_BOX,
  box: null,
  lastFailure: 'UNAVAILABLE',
};

describe('Registro de asignación de box (VF-021, R6)', () => {
  it('sin registro previo, una ejecución fallida deja al paciente pendiente de box con la causa', () => {
    const decision = applyConnectorOutcome(
      null,
      patient,
      { kind: 'PENDING_BOX', lastFailure: 'TIMEOUT', attempts: 3 },
      at,
    );
    expect(decision).toEqual({
      record: { ...pending, lastFailure: 'TIMEOUT' },
      changed: true,
      keptAssignment: false,
    });
  });

  it('una ejecución exitosa registra el box, aunque antes estuviera pendiente', () => {
    const decision = applyConnectorOutcome(
      pending,
      patient,
      { kind: 'ASSIGNED', box: boxId('BOX-2'), attempts: 1 },
      later,
    );
    expect(decision.changed).toBe(true);
    expect(decision.record).toEqual({
      patientId: patient,
      idempotencyKey: bedAssignmentKeyFor(patient),
      attempts: 1,
      source: 'CONNECTOR',
      updatedAt: later,
      status: BedAssignmentStatus.ASSIGNED,
      box: boxId('BOX-2'),
      lastFailure: null,
    });
  });

  it('una falla posterior no deshace una asignación confirmada (misma clave, mismo box remoto)', () => {
    const assigned = applyConnectorOutcome(
      null,
      patient,
      { kind: 'ASSIGNED', box: boxId('BOX-2'), attempts: 2 },
      at,
    ).record;
    const decision = applyConnectorOutcome(
      assigned,
      patient,
      { kind: 'PENDING_BOX', lastFailure: 'UNAVAILABLE', attempts: 3 },
      later,
    );
    expect(decision).toEqual({ record: assigned, changed: false, keptAssignment: true });
  });

  it('rechaza un registro de otro paciente y una ejecución sin intentos', () => {
    expect(() =>
      applyConnectorOutcome(
        pending,
        patientId('PAC-T999'),
        { kind: 'ASSIGNED', box: boxId('BOX-1'), attempts: 1 },
        at,
      ),
    ).toThrow(InvalidBedAssignmentRecordError);
    expect(() =>
      applyConnectorOutcome(
        null,
        patient,
        { kind: 'PENDING_BOX', lastFailure: 'TIMEOUT', attempts: 0 },
        at,
      ),
    ).toThrow(InvalidBedAssignmentRecordError);
  });

  it('la reconciliación pasa un pendiente a asignado con el box remoto y conserva sus intentos', () => {
    expect(reconcilePendingAssignment(pending, boxId('BOX-4'), later)).toEqual({
      patientId: patient,
      idempotencyKey: bedAssignmentKeyFor(patient),
      attempts: 3,
      source: 'RECONCILIATION',
      updatedAt: later,
      status: BedAssignmentStatus.ASSIGNED,
      box: boxId('BOX-4'),
      lastFailure: null,
    });
  });

  it('solo se reconcilia un registro pendiente', () => {
    const assigned = reconcilePendingAssignment(pending, boxId('BOX-4'), later);
    const attempt = () => reconcilePendingAssignment(assigned, boxId('BOX-4'), later);
    expect(attempt).toThrow(InvalidBedAssignmentRecordError);
    expect(attempt).toThrow(/PENDING_BOX|ASSIGNED/);
  });
});
