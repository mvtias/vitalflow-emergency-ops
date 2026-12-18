import { MAX_IDENTIFIER_LENGTH, parseAssignBedRequest } from '@vitalflow/shared';
import { patientId } from '../value-objects/identifiers';
import { BedAssignmentStatus, bedAssignmentKeyFor } from './bed-assignment';

describe('Asignación de box (estado de integración)', () => {
  it('debe derivar siempre la misma clave para el mismo paciente (reintentos y reinicios)', () => {
    const key = bedAssignmentKeyFor(patientId('PAC-T01'));
    expect(bedAssignmentKeyFor(patientId('PAC-T01'))).toBe(key);
    expect(key).toBe('asignacion-PAC-T01');
  });

  it('debe derivar claves distintas para pacientes distintos', () => {
    expect(bedAssignmentKeyFor(patientId('PAC-T01'))).not.toBe(
      bedAssignmentKeyFor(patientId('PAC-T02')),
    );
  });

  it('debe producir una clave aceptada por el contrato incluso con el paciente_id más largo', () => {
    const longest = patientId('P'.repeat(MAX_IDENTIFIER_LENGTH));
    const request = { paciente_id: longest, clave: bedAssignmentKeyFor(longest) };
    expect(parseAssignBedRequest(request).ok).toBe(true);
  });

  it('debe distinguir pendiente de box de asignado y de no solicitado', () => {
    expect(new Set(Object.values(BedAssignmentStatus)).size).toBe(4);
    expect(BedAssignmentStatus.PENDING_BOX).toBe('PENDING_BOX');
  });
});
