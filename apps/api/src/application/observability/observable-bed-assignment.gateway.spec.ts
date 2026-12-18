import { boxId, patientId } from '../../domain/value-objects/identifiers';
import type {
  BedAssignmentAttempt,
  BedAssignmentGateway,
  RemoteBedAssignment,
} from '../ports/bed-assignment.gateway.port';
import { ObservableBedAssignmentGateway } from './observable-bed-assignment.gateway';
import { InMemoryOperationalMetricsCollector } from './operational-metrics.collector';

describe('ObservableBedAssignmentGateway (VF-014)', () => {
  it('clasifica cada resultado de intento, mide duración y no expone paciente ni box', async () => {
    const responses: BedAssignmentAttempt[] = [
      { kind: 'UNAVAILABLE', httpStatus: 503 },
      { kind: 'TIMEOUT' },
      { kind: 'TRANSPORT_ERROR', message: 'HTTP 409' },
      { kind: 'ASSIGNED', box: boxId('BOX-7') },
    ];
    let idx = 0;
    const remoteList: readonly RemoteBedAssignment[] = [
      { patientId: patientId('PAC-T101'), box: boxId('BOX-7') },
    ];
    const inner: BedAssignmentGateway = {
      requestAssignment: () => Promise.resolve(responses[idx++]!),
      listAssignments: () => Promise.resolve(remoteList),
    };

    const ticks = [1000, 1080, 2000, 5000, 6000, 6015, 7000, 7120];
    let tickIdx = 0;
    const collector = new InMemoryOperationalMetricsCollector();
    const gateway = new ObservableBedAssignmentGateway(inner, collector, () => ticks[tickIdx++]!);

    const p = patientId('PAC-T101');
    for (let i = 0; i < 4; i += 1) {
      await gateway.requestAssignment(p, 'clave-secreta-pac-t101', 3000);
    }
    expect(await gateway.listAssignments()).toEqual(remoteList);

    expect(collector.events()).toEqual([
      {
        kind: 'BED_CONNECTOR_ATTEMPT',
        outcome: 'UNAVAILABLE_503',
        httpStatus: 503,
        durationMs: 80,
      },
      { kind: 'BED_CONNECTOR_ATTEMPT', outcome: 'TIMEOUT', httpStatus: null, durationMs: 3000 },
      {
        kind: 'BED_CONNECTOR_ATTEMPT',
        outcome: 'TRANSPORT_ERROR',
        httpStatus: null,
        durationMs: 15,
      },
      { kind: 'BED_CONNECTOR_ATTEMPT', outcome: 'ASSIGNED', httpStatus: 200, durationMs: 120 },
    ]);

    const serialized = JSON.stringify(collector.events());
    expect(serialized).not.toContain('PAC-');
    expect(serialized).not.toContain('BOX-');
    expect(serialized).not.toContain('clave-secreta');
  });
});
