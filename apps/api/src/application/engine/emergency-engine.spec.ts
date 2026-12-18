import { InMemoryAuditTrailReader } from '../../infrastructure/persistence/in-memory/in-memory-audit-trail.reader';
import { InMemoryUnitOfWork } from '../../infrastructure/persistence/in-memory/in-memory-unit-of-work';
import { InMemoryWaitingEpisodesReader } from '../../infrastructure/persistence/in-memory/in-memory-waiting-episodes.reader';
import { DomainError, InvalidIdentifierError } from '../../domain/errors';
import { TargetTimePolicy } from '../../domain/policies/target-time-policy';
import { ClinicalTime } from '../../domain/value-objects/clinical-time';
import { boxId, patientId } from '../../domain/value-objects/identifiers';
import { DEMO_TARGET_TIMES_CONFIG } from '../demo/emergency-operations-demo';
import type {
  BedAssignmentAttempt,
  BedAssignmentGateway,
} from '../ports/bed-assignment.gateway.port';
import { EMERGENCY_ENGINE, EmergencyEngine } from './emergency-engine';

/** Simulador de camas guionizado: cada intento responde lo que indique `next`. */
class ScriptedBedGateway implements BedAssignmentGateway {
  readonly keys: string[] = [];

  constructor(private readonly next: () => BedAssignmentAttempt) {}

  requestAssignment(_patient: unknown, idempotencyKey: string): Promise<BedAssignmentAttempt> {
    this.keys.push(idempotencyKey);
    return Promise.resolve(this.next());
  }

  listAssignments(): Promise<[]> {
    return Promise.resolve([]);
  }
}

function buildEngine(options: { now: string; bed: BedAssignmentGateway }) {
  const uow = new InMemoryUnitOfWork();
  const engine = new EmergencyEngine({
    unitOfWork: uow,
    waitingEpisodes: new InMemoryWaitingEpisodesReader(uow),
    auditTrail: new InMemoryAuditTrailReader(uow),
    saturationAlerts: { list: () => Promise.resolve([...uow.state.saturationAlerts]) },
    bedGateway: options.bed,
    targets: TargetTimePolicy.fromConfig(DEMO_TARGET_TIMES_CONFIG),
    clock: { now: () => ClinicalTime.parse(options.now) },
  });
  return { engine, uow };
}

const llegada = (eventId: string, patient: string, at: string) => ({
  event_id: eventId,
  paciente_id: patient,
  tipo: 'llegada',
  fecha_hora: at,
});
const triage = (eventId: string, patient: string, categoria: number, at: string) => ({
  event_id: eventId,
  paciente_id: patient,
  tipo: 'triage',
  categoria,
  fecha_hora: at,
});

describe('EmergencyEngine (fachada de aplicación, VF-022)', () => {
  const ASSIGNED: BedAssignmentAttempt = { kind: 'ASSIGNED', box: boxId('BOX-1') };
  const UNAVAILABLE: BedAssignmentAttempt = { kind: 'UNAVAILABLE', httpStatus: 503 };

  it('expone un símbolo de inyección estable para la composición', () => {
    expect(typeof EMERGENCY_ENGINE).toBe('symbol');
  });

  it('procesa llegada y triage con ACCEPTED y reconoce un duplicado sin efectos', async () => {
    const { engine, uow } = buildEngine({
      now: '2030-05-10T08:00',
      bed: new ScriptedBedGateway(() => ASSIGNED),
    });

    expect((await engine.ingestEvent(llegada('EV-1', 'PAC-1', '2030-05-10T08:00'))).outcome).toBe(
      'ACCEPTED',
    );
    expect((await engine.ingestEvent(triage('EV-2', 'PAC-1', 4, '2030-05-10T08:05'))).outcome).toBe(
      'ACCEPTED',
    );

    const auditBefore = uow.state.audit.length;
    const repeated = await engine.ingestEvent(llegada('EV-1', 'PAC-1', '2030-05-10T08:00'));
    expect(repeated.outcome).toBe('DUPLICATE');
    expect(uow.state.audit.length).toBe(auditBefore + 1);
    expect(uow.state.audit.at(-1)?.kind).toBe('EVENT_DUPLICATE_IGNORED');
  });

  it('rechaza un evento con estructura inválida y lo audita como REJECTED_STRUCTURAL', async () => {
    const { engine, uow } = buildEngine({
      now: '2030-05-10T08:00',
      bed: new ScriptedBedGateway(() => ASSIGNED),
    });

    const result = await engine.ingestEvent({ foo: 1 });

    expect(result.outcome).toBe('REJECTED_STRUCTURAL');
    expect(uow.state.audit.map((e) => e.kind)).toEqual(['EVENT_REJECTED']);
  });

  it('rechaza un alta antes del triage con REJECTED_STATE', async () => {
    const { engine } = buildEngine({
      now: '2030-05-10T08:00',
      bed: new ScriptedBedGateway(() => ASSIGNED),
    });
    await engine.ingestEvent(llegada('EV-1', 'PAC-1', '2030-05-10T08:00'));

    const result = await engine.ingestEvent({
      event_id: 'EV-9',
      paciente_id: 'PAC-1',
      tipo: 'alta',
      fecha_hora: '2030-05-10T08:10',
    });

    expect(result).toMatchObject({ outcome: 'REJECTED_STATE', code: 'INVALID_TRANSITION' });
  });

  it('evalúa la cola en la hora solicitada y calcula la espera desde el triage', async () => {
    const { engine } = buildEngine({
      now: '2030-05-10T08:00',
      bed: new ScriptedBedGateway(() => ASSIGNED),
    });
    await engine.ingestEvent(llegada('EV-1', 'PAC-1', '2030-05-10T08:00'));
    await engine.ingestEvent(triage('EV-2', 'PAC-1', 4, '2030-05-10T08:05'));

    const queue = await engine.queue('2030-05-10T08:30');

    expect(queue.evaluatedAt.toString()).toBe('2030-05-10T08:30');
    expect(queue.entries).toHaveLength(1);
    expect(queue.entries[0]).toMatchObject({ patientId: 'PAC-1', waitingMinutes: 25 });
  });

  it('rechaza una hora inexistente con un error de dominio (no con un fallo del servidor)', async () => {
    const { engine } = buildEngine({
      now: '2030-05-10T08:00',
      bed: new ScriptedBedGateway(() => ASSIGNED),
    });

    await expect(engine.queue('2030-02-31T10:00')).rejects.toBeInstanceOf(DomainError);
  });

  it('escala a C3 a un paciente C4 con espera mayor al doble del objetivo, con motivo y auditoría', async () => {
    const { engine, uow } = buildEngine({
      now: '2030-05-10T08:00',
      bed: new ScriptedBedGateway(() => ASSIGNED),
    });
    await engine.ingestEvent(llegada('EV-1', 'PAC-1', '2030-05-10T08:00'));
    await engine.ingestEvent(triage('EV-2', 'PAC-1', 4, '2030-05-10T08:05'));

    const summary = await engine.evaluateEscalations('2030-05-10T12:10');

    expect(summary.escalated).toHaveLength(1);
    expect(summary.escalated[0]?.record.toCategory.label).toBe('C3');
    expect(uow.state.audit.some((e) => e.kind === 'CATEGORY_ESCALATED')).toBe(true);
    // Idempotente: una segunda evaluación en el mismo instante no escala de nuevo.
    expect((await engine.evaluateEscalations('2030-05-10T12:10')).escalated).toHaveLength(0);
  });

  it('asigna box con la clave determinista y persiste el registro ASSIGNED', async () => {
    const bed = new ScriptedBedGateway(() => ASSIGNED);
    const { engine, uow } = buildEngine({ now: '2030-05-10T11:00', bed });

    const result = await engine.assignBed('PAC-1');

    expect(result).toMatchObject({
      kind: 'ASSIGNED',
      attempts: 1,
      idempotencyKey: 'asignacion-PAC-1',
    });
    expect(bed.keys).toEqual(['asignacion-PAC-1']);
    expect(uow.state.bedAssignments.get(patientId('PAC-1'))?.status).toBe('ASSIGNED');
  });

  it('agotar los reintentos deja PENDING_BOX sin alterar el episodio clínico (R6)', async () => {
    const { engine, uow } = buildEngine({
      now: '2030-05-10T11:00',
      bed: new ScriptedBedGateway(() => UNAVAILABLE),
    });
    await engine.ingestEvent(llegada('EV-1', 'PAC-1', '2030-05-10T08:00'));
    await engine.ingestEvent(triage('EV-2', 'PAC-1', 4, '2030-05-10T08:05'));

    const result = await engine.assignBed('PAC-1');

    expect(result).toMatchObject({ kind: 'PENDING_BOX', attempts: 3 });
    expect(uow.state.bedAssignments.get(patientId('PAC-1'))?.status).toBe('PENDING_BOX');
    expect((await engine.queue('2030-05-10T11:00')).entries[0]?.patientId).toBe('PAC-1');
  });

  it('lista pendientes y los recupera cuando el sistema de camas vuelve a estar disponible', async () => {
    let available = false;
    const { engine } = buildEngine({
      now: '2030-05-10T08:00',
      bed: new ScriptedBedGateway(() => (available ? ASSIGNED : UNAVAILABLE)),
    });

    await engine.assignBed('PAC-1');
    expect((await engine.listPendingBedAssignments()).map((p) => p.patientId)).toEqual(['PAC-1']);

    available = true;
    const summary = await engine.reconcilePendingBeds(true);

    expect(summary.retriedAssigned).toEqual([{ patientId: 'PAC-1', box: 'BOX-1' }]);
    expect(summary.remainingPending).toEqual([]);
    expect(await engine.listPendingBedAssignments()).toEqual([]);
  });

  it('filtra la bitácora por paciente y valida el formato de los identificadores', async () => {
    const { engine } = buildEngine({
      now: '2030-05-10T08:00',
      bed: new ScriptedBedGateway(() => ASSIGNED),
    });
    await engine.ingestEvent(llegada('EV-1', 'PAC-1', '2030-05-10T08:00'));
    await engine.ingestEvent(llegada('EV-3', 'PAC-2', '2030-05-10T08:01'));

    const entries = await engine.auditTrail({ patientId: 'PAC-1' });

    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every((e) => e.patientId === 'PAC-1')).toBe(true);
    await expect(engine.auditTrail({ patientId: '' })).rejects.toBeInstanceOf(
      InvalidIdentifierError,
    );
  });

  it('no emite alertas de saturación con pocos pacientes C3 en espera', async () => {
    const { engine } = buildEngine({
      now: '2030-05-10T08:00',
      bed: new ScriptedBedGateway(() => ASSIGNED),
    });
    expect(await engine.saturationAlerts()).toEqual([]);
  });
});
