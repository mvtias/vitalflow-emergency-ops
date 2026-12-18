import { syntheticEvent as ev } from '../../../domain/testing/synthetic-events.fixture';
import { ClinicalTime } from '../../../domain/value-objects/clinical-time';
import { eventId, patientId } from '../../../domain/value-objects/identifiers';
import { PatientEpisode } from '../../../domain/patient/patient-episode';
import { InMemoryUnitOfWork } from './in-memory-unit-of-work';

const entry = (id: string) => ({
  eventId: eventId(id),
  patientId: patientId('PAC-T01'),
  occurredAt: ClinicalTime.parse('2030-01-15T08:00'),
  fingerprint: id,
  outcome: 'ACCEPTED' as const,
  rejectionCode: null,
});

describe('Unidad de trabajo en memoria (doble de prueba, no persistencia definitiva)', () => {
  it('debe confirmar todos los cambios cuando el trabajo termina bien', async () => {
    const uow = new InMemoryUnitOfWork();
    await uow.run(async (ports) => {
      expect(await ports.processedEvents.insertIfAbsent(entry('EV-T1'))).toBe('INSERTED');
      expect(await ports.processedEvents.insertIfAbsent(entry('EV-T1'))).toBe('ALREADY_EXISTS');
      await ports.episodes.save(PatientEpisode.start(ev.llegada('PAC-T01', '08:00')).episode);
      await ports.audit.append({
        kind: 'EVENT_ACCEPTED',
        at: ClinicalTime.parse('2030-01-15T08:00'),
        patientId: null,
        eventId: null,
        reason: 'x',
        details: {},
      });
    });
    expect(uow.state.processedEvents.size).toBe(1);
    expect(uow.state.episodes.size).toBe(1);
    expect(uow.state.audit).toHaveLength(1);
  });

  it('no debe confirmar nada si el trabajo falla (todo o nada)', async () => {
    const uow = new InMemoryUnitOfWork();
    await expect(
      uow.run(async (ports) => {
        await ports.processedEvents.insertIfAbsent(entry('EV-T1'));
        throw new Error('falla');
      }),
    ).rejects.toThrow('falla');
    expect(uow.state.processedEvents.size).toBe(0);
    // La cola sigue operativa después de una falla.
    await uow.run(async (ports) => ports.processedEvents.insertIfAbsent(entry('EV-T2')));
    expect(uow.state.processedEvents.size).toBe(1);
  });

  it('debe devolver una instancia nueva del episodio en cada lectura', async () => {
    const uow = new InMemoryUnitOfWork();
    await uow.run(async (ports) =>
      ports.episodes.save(PatientEpisode.start(ev.llegada('PAC-T01', '08:00')).episode),
    );
    await uow.run(async (ports) => {
      const a = await ports.episodes.findByPatientId(patientId('PAC-T01'));
      a?.apply(ev.triage('PAC-T01', '08:05', 3)); // mutación sin guardar
      const b = await ports.episodes.findByPatientId(patientId('PAC-T01'));
      expect(a).not.toBe(b);
      expect(b?.status).toBe('AWAITING_TRIAGE');
      expect(await ports.episodes.findByPatientId(patientId('PAC-T99'))).toBeNull();
      expect(await ports.processedEvents.findById(eventId('EV-T9'))).toBeNull();
    });
  });

  it('debe serializar ejecuciones concurrentes dentro del proceso', async () => {
    const uow = new InMemoryUnitOfWork();
    const order: string[] = [];
    await Promise.all([
      uow.run(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        order.push('primera');
      }),
      uow.run(async () => {
        order.push('segunda');
      }),
    ]);
    expect(order).toEqual(['primera', 'segunda']);
  });
});
