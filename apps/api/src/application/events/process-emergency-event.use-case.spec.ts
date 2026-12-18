import type { EmergencyEventRecord } from '@vitalflow/shared';
import { syntheticRecord as rec } from '../../domain/testing/synthetic-events.fixture';
import { ClinicalTime } from '../../domain/value-objects/clinical-time';
import { patientId } from '../../domain/value-objects/identifiers';
import { ManualClock } from '../../infrastructure/clock/manual-clock';
import { InMemoryUnitOfWork } from '../../infrastructure/persistence/in-memory/in-memory-unit-of-work';
import type { TransactionalPorts, UnitOfWork } from '../ports/unit-of-work.port';
import { ProcessEmergencyEventUseCase } from './process-emergency-event.use-case';

const P = 'PAC-T01';
const line = (record: EmergencyEventRecord) => JSON.stringify(record);

function setup() {
  const uow = new InMemoryUnitOfWork();
  const clock = new ManualClock(ClinicalTime.parse('2030-01-15T23:59'));
  return { uow, clock, useCase: new ProcessEmergencyEventUseCase(uow, clock) };
}

/** Envuelve una unidad de trabajo reemplazando puertos (doble de prueba para fallas). */
function withPorts(
  base: UnitOfWork,
  override: (ports: TransactionalPorts) => TransactionalPorts,
): UnitOfWork {
  return { run: (work) => base.run((ports) => work(override(ports))) };
}

describe('Caso de uso: procesar evento de urgencia', () => {
  describe('eventos aceptados', () => {
    it('debe aplicar cada tipo de evento en un ciclo completo con alta', async () => {
      const { uow, useCase } = setup();
      const outcomes = [];
      for (const r of [
        rec.llegada(P, '08:00'),
        rec.triage(P, '08:05', 3),
        rec.inicioAtencion(P, '08:30', 'BOX-2'),
        rec.alta(P, '09:00'),
      ]) {
        const result = await useCase.processLine(line(r));
        outcomes.push(result.outcome === 'ACCEPTED' ? result.transition.to : result.outcome);
      }
      expect(outcomes).toEqual(['AWAITING_TRIAGE', 'WAITING_CARE', 'IN_CARE', 'DISCHARGED']);
      expect(uow.state.episodes.get(patientId(P))).toMatchObject({
        status: 'DISCHARGED',
        careBox: 'BOX-2',
      });
      expect(uow.state.processedEvents.size).toBe(4);
      expect(uow.state.audit.map((a) => a.kind)).toEqual(Array(4).fill('STATE_CHANGED'));
    });

    it('debe aceptar hospitalización como cierre', async () => {
      const { useCase } = setup();
      for (const r of [
        rec.llegada(P, '08:00'),
        rec.triage(P, '08:01', 2),
        rec.inicioAtencion(P, '08:02'),
      ]) {
        await useCase.processLine(line(r));
      }
      const result = await useCase.processLine(line(rec.hospitalizacion(P, '09:00')));
      expect(result.outcome === 'ACCEPTED' && result.transition.to).toBe('HOSPITALIZED');
    });

    it('debe aceptar eventos del mismo episodio con igual fecha_hora', async () => {
      const { useCase } = setup();
      await useCase.processLine(line(rec.llegada(P, '08:00')));
      expect((await useCase.processLine(line(rec.triage(P, '08:00', 4)))).outcome).toBe('ACCEPTED');
    });

    it('debe procesar un evento ya deserializado', async () => {
      const { useCase } = setup();
      expect((await useCase.processRecord(rec.llegada(P, '08:00'))).outcome).toBe('ACCEPTED');
    });

    it('debe registrar la auditoría con la hora del reloj inyectado y la del evento por separado', async () => {
      const { uow, useCase } = setup();
      await useCase.processLine(line(rec.llegada(P, '08:00')));
      const [entry] = uow.state.audit;
      expect(entry?.at.toString()).toBe('2030-01-15T23:59');
      expect(entry?.details).toMatchObject({
        occurredAt: '2030-01-15T08:00',
        from: null,
        to: 'AWAITING_TRIAGE',
      });
      expect(entry?.reason).toContain('aceptado');
    });
  });

  describe('rechazos estructurales', () => {
    it('debe rechazar JSON mal formado sin indexarlo ni crear episodios', async () => {
      const { uow, useCase } = setup();
      const result = await useCase.processLine('{"event_id": "EV-X1",');
      expect(result).toMatchObject({ outcome: 'REJECTED_STRUCTURAL', rawEventId: null });
      expect(uow.state.processedEvents.size).toBe(0);
      expect(uow.state.episodes.size).toBe(0);
      expect(uow.state.audit[0]).toMatchObject({ kind: 'EVENT_REJECTED', eventId: null });
      expect(uow.state.audit[0]?.details['issues']).toBe('INVALID_JSON:-');
    });

    it('debe rechazar campos inválidos o desconocidos conservando el event_id informado', async () => {
      const { uow, useCase } = setup();
      const bad = { ...rec.llegada(P, '08:00'), prioridad: 'alta', fecha_hora: '2030-01-15T25:00' };
      const result = await useCase.processLine(JSON.stringify(bad));
      expect(result.outcome).toBe('REJECTED_STRUCTURAL');
      expect(result.outcome === 'REJECTED_STRUCTURAL' && result.issues.map((i) => i.code)).toEqual([
        'INVALID_VALUE',
        'UNKNOWN_FIELD',
      ]);
      expect(result.outcome === 'REJECTED_STRUCTURAL' && result.rawEventId).toBe(bad.event_id);
      expect(uow.state.processedEvents.size).toBe(0);
    });

    it('debe rechazar entradas no objeto en processRecord', async () => {
      const { useCase } = setup();
      expect(await useCase.processRecord(['x'])).toMatchObject({
        outcome: 'REJECTED_STRUCTURAL',
        rawEventId: null,
      });
    });

    it('debe truncar un event_id informado demasiado largo en el resultado', async () => {
      const { useCase } = setup();
      const result = await useCase.processRecord({ event_id: 'E'.repeat(500) });
      expect(result.outcome === 'REJECTED_STRUCTURAL' && result.rawEventId?.length).toBe(64);
    });
  });

  describe('idempotencia', () => {
    it('debe ignorar un duplicado idéntico sin cambiar el estado de negocio (CA3, en memoria)', async () => {
      const { uow, useCase } = setup();
      const arrival = rec.llegada(P, '08:00');
      await useCase.processLine(line(arrival));
      const episodesBefore = new Map(uow.state.episodes);
      const processedBefore = new Map(uow.state.processedEvents);

      const result = await useCase.processLine(line(arrival));

      expect(result.outcome).toBe('DUPLICATE');
      expect(uow.state.episodes).toEqual(episodesBefore);
      expect(uow.state.processedEvents).toEqual(processedBefore);
      expect(uow.state.audit.at(-1)).toMatchObject({
        kind: 'EVENT_DUPLICATE_IGNORED',
        details: { firstOutcome: 'ACCEPTED' },
      });
    });

    it('debe tratar como duplicado un reenvío con los campos en otro orden', async () => {
      const { useCase } = setup();
      const t = rec.llegada(P, '08:00');
      await useCase.processLine(line(t));
      const reordered = JSON.stringify({
        fecha_hora: t.fecha_hora,
        tipo: t.tipo,
        paciente_id: t.paciente_id,
        event_id: t.event_id,
      });
      expect((await useCase.processLine(reordered)).outcome).toBe('DUPLICATE');
    });

    it('debe rechazar como conflicto un mismo event_id con contenido distinto; prevalece el primero', async () => {
      const { uow, useCase } = setup();
      await useCase.processLine(line(rec.llegada(P, '08:00')));
      const triage = rec.triage(P, '08:05', 3);
      await useCase.processLine(line(triage));

      const result = await useCase.processLine(
        line({ ...triage, categoria: 1 } as EmergencyEventRecord),
      );

      expect(result.outcome).toBe('CONFLICT');
      expect(uow.state.episodes.get(patientId(P))?.originalCategory?.label).toBe('C3');
      expect(uow.state.processedEvents.get(triage.event_id as never)?.fingerprint).toContain(
        '"categoria":3',
      );
      expect(uow.state.audit.at(-1)?.kind).toBe('EVENT_ID_CONFLICT');
    });

    it('debe tratar el reenvío de un evento rechazado como duplicado, sin reevaluarlo', async () => {
      const { useCase } = setup();
      const early = rec.triage(P, '08:00', 3); // triage sin llegada → rechazo de estado
      expect(await useCase.processLine(line(early))).toMatchObject({
        outcome: 'REJECTED_STATE',
        code: 'INVALID_TRANSITION',
      });
      await useCase.processLine(line(rec.llegada(P, '08:05')));
      expect(await useCase.processLine(line(early))).toMatchObject({ outcome: 'DUPLICATE' });
    });
  });

  describe('rechazos de estado', () => {
    it('debe rechazar una transición inválida sin mutar el episodio', async () => {
      const { uow, useCase } = setup();
      await useCase.processLine(line(rec.llegada(P, '08:00')));
      const before = uow.state.episodes.get(patientId(P));

      const result = await useCase.processLine(line(rec.alta(P, '08:10')));

      expect(result).toMatchObject({ outcome: 'REJECTED_STATE', code: 'INVALID_TRANSITION' });
      expect(uow.state.episodes.get(patientId(P))).toBe(before);
      expect(
        uow.state.processedEvents.get(
          result.outcome === 'REJECTED_STATE' ? result.eventId : ('' as never),
        ),
      ).toMatchObject({
        outcome: 'REJECTED',
        rejectionCode: 'INVALID_TRANSITION',
      });
      expect(uow.state.audit.at(-1)).toMatchObject({
        kind: 'EVENT_REJECTED',
        details: { code: 'INVALID_TRANSITION' },
      });
    });

    it('debe rechazar un evento de un paciente sin llegada (alta antes del triage, CA4)', async () => {
      const { uow, useCase } = setup();
      const result = await useCase.processLine(line(rec.alta(P, '08:00')));
      expect(result).toMatchObject({ outcome: 'REJECTED_STATE', code: 'INVALID_TRANSITION' });
      expect(uow.state.episodes.size).toBe(0);
    });

    it('debe distinguir el desorden temporal de una transición inválida', async () => {
      const { useCase } = setup();
      await useCase.processLine(line(rec.llegada(P, '08:00')));
      const result = await useCase.processLine(line(rec.triage(P, '07:30', 3)));
      expect(result).toMatchObject({ outcome: 'REJECTED_STATE', code: 'TEMPORAL_REGRESSION' });
    });
  });

  describe('fallas de puertos', () => {
    it('debe propagar la falla y no confirmar efectos parciales', async () => {
      const { uow, clock } = setup();
      const failingAudit = withPorts(uow, (ports) => ({
        ...ports,
        audit: { append: async () => Promise.reject(new Error('falla simulada de auditoría')) },
      }));
      const useCase = new ProcessEmergencyEventUseCase(failingAudit, clock);

      await expect(useCase.processLine(line(rec.llegada(P, '08:00')))).rejects.toThrow(
        'falla simulada',
      );
      expect(uow.state.processedEvents.size).toBe(0);
      expect(uow.state.episodes.size).toBe(0);
      expect(uow.state.audit).toHaveLength(0);
    });

    it('debe propagar errores no de dominio del repositorio sin tratarlos como rechazo', async () => {
      const { uow, clock } = setup();
      const failingRepo = withPorts(uow, (ports) => ({
        ...ports,
        episodes: {
          ...ports.episodes,
          findByPatientId: async () => Promise.reject(new Error('BD no disponible')),
        },
      }));
      await expect(
        new ProcessEmergencyEventUseCase(failingRepo, clock).processLine(
          line(rec.llegada(P, '08:00')),
        ),
      ).rejects.toThrow('BD no disponible');
      expect(uow.state.processedEvents.size).toBe(0);
    });

    it('debe reclasificar ante una carrera de idempotencia y descartar la decisión en memoria', async () => {
      const { uow, clock, useCase } = setup();
      const arrival = rec.llegada(P, '08:00');
      await useCase.processLine(line(arrival));
      let reads = 0;
      // Simula que otro proceso insertó el evento entre la lectura y la inserción.
      const racing = withPorts(uow, (ports) => ({
        ...ports,
        processedEvents: {
          findById: async (id) => (reads++ === 0 ? null : ports.processedEvents.findById(id)),
          insertIfAbsent: (entry) => ports.processedEvents.insertIfAbsent(entry),
        },
        episodes: { ...ports.episodes, findByPatientId: async () => null },
      }));
      const before = new Map(uow.state.episodes);

      const result = await new ProcessEmergencyEventUseCase(racing, clock).processLine(
        line(arrival),
      );

      expect(result.outcome).toBe('DUPLICATE');
      expect(uow.state.episodes).toEqual(before);
    });

    it('no debe convertir en rechazo un error inesperado que no es de dominio', async () => {
      const { uow, clock } = setup();
      const corrupt = withPorts(uow, (ports) => ({
        ...ports,
        episodes: {
          ...ports.episodes,
          findByPatientId: async () =>
            ({
              apply: () => {
                throw new TypeError('defecto inesperado');
              },
            }) as never,
        },
      }));
      await expect(
        new ProcessEmergencyEventUseCase(corrupt, clock).processLine(line(rec.llegada(P, '08:00'))),
      ).rejects.toThrow(TypeError);
      expect(uow.state.processedEvents.size).toBe(0);
    });

    it('debe fallar explícitamente si el almacén es inconsistente tras una carrera', async () => {
      const { uow, clock } = setup();
      const broken = withPorts(uow, (ports) => ({
        ...ports,
        processedEvents: {
          findById: async () => null,
          insertIfAbsent: async () => 'ALREADY_EXISTS' as const,
        },
      }));
      await expect(
        new ProcessEmergencyEventUseCase(broken, clock).processLine(line(rec.llegada(P, '08:00'))),
      ).rejects.toThrow('no lo encuentra');
    });
  });
});
