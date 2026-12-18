import type { EmergencyEventRecord } from '@vitalflow/shared';
import { syntheticRecord as rec } from '../../domain/testing/synthetic-events.fixture';
import { ClinicalTime } from '../../domain/value-objects/clinical-time';
import { ManualClock } from '../../infrastructure/clock/manual-clock';
import { InMemoryUnitOfWork } from '../../infrastructure/persistence/in-memory/in-memory-unit-of-work';
import type { UnitOfWork } from '../ports/unit-of-work.port';
import { IngestEventStreamUseCase } from './ingest-event-stream.use-case';
import { ProcessEmergencyEventUseCase } from './process-emergency-event.use-case';

const line = (record: EmergencyEventRecord) => JSON.stringify(record);

function ingest(uow: UnitOfWork = new InMemoryUnitOfWork()) {
  const clock = new ManualClock(ClinicalTime.parse('2030-01-15T12:00'));
  return new IngestEventStreamUseCase(new ProcessEmergencyEventUseCase(uow, clock));
}

/** Stream sintético con todos los casos: aceptados, duplicado, conflicto, estructurales y de estado. */
function syntheticStream(): string[] {
  const a1 = rec.llegada('PAC-T01', '08:00');
  const t1 = rec.triage('PAC-T01', '08:05', 4);
  return [
    line(a1),
    line(a1), // duplicado idéntico
    '',
    line(rec.alta('PAC-T02', '08:06')), // alta sin llegada
    line(t1),
    '{roto',
    line({ ...t1, categoria: 2 } as EmergencyEventRecord), // conflicto
    line(rec.llegada('PAC-T02', '08:10')),
    line(rec.triage('PAC-T02', '08:09', 5)), // regresión temporal
    line(rec.triage('PAC-T02', '08:10', 5)), // misma hora que la llegada: válido
    line(rec.inicioAtencion('PAC-T01', '08:30')),
  ];
}

describe('Caso de uso: ingestión de stream JSONL', () => {
  it('debe clasificar y contar cada evento sin detenerse ante rechazos', async () => {
    const summary = await ingest().execute(syntheticStream());

    expect(summary).toMatchObject({
      received: 10,
      accepted: 5,
      duplicates: 1,
      conflicts: 1,
      rejectedStructural: 1,
      rejectedState: 2,
      aborted: null,
    });
    expect(summary.results.map((r) => `${r.lineNumber}:${r.result.outcome}`)).toEqual([
      '1:ACCEPTED',
      '2:DUPLICATE',
      '4:REJECTED_STATE',
      '5:ACCEPTED',
      '6:REJECTED_STRUCTURAL',
      '7:CONFLICT',
      '8:ACCEPTED',
      '9:REJECTED_STATE',
      '10:ACCEPTED',
      '11:ACCEPTED',
    ]);
    expect(summary.rejectedEventIds).toHaveLength(3);
  });

  it('debe continuar el ciclo del paciente después de un rechazo', async () => {
    const uow = new InMemoryUnitOfWork();
    await ingest(uow).execute(syntheticStream());
    expect(
      [...uow.state.episodes.values()].map((e) => `${e.patientId}:${e.status}`).sort(),
    ).toEqual(['PAC-T01:IN_CARE', 'PAC-T02:WAITING_CARE']);
  });

  it('debe ser determinista: la misma entrada produce el mismo resultado y la misma auditoría', async () => {
    const stream = syntheticStream();
    const [uowA, uowB] = [new InMemoryUnitOfWork(), new InMemoryUnitOfWork()];
    const [a, b] = [await ingest(uowA).execute(stream), await ingest(uowB).execute(stream)];
    expect(b).toEqual(a);
    expect(JSON.stringify(uowB.state.audit)).toBe(JSON.stringify(uowA.state.audit));
  });

  it('debe aceptar fuentes asíncronas', async () => {
    async function* source() {
      yield line(rec.llegada('PAC-T09', '09:00'));
    }
    expect((await ingest().execute(source())).accepted).toBe(1);
  });

  it('debe detener el stream ante una falla de infraestructura conservando lo confirmado', async () => {
    const uow = new InMemoryUnitOfWork();
    let calls = 0;
    const flaky: UnitOfWork = {
      run: (work) =>
        ++calls === 2 ? Promise.reject(new Error('conexión perdida')) : uow.run(work),
    };
    const stream = [
      line(rec.llegada('PAC-T01', '08:00')),
      line(rec.llegada('PAC-T02', '08:01')),
      line(rec.llegada('PAC-T03', '08:02')),
    ];

    const summary = await ingest(flaky).execute(stream);

    expect(summary.aborted).toEqual({
      stage: 'PROCESSING',
      lineNumber: 2,
      message: 'conexión perdida',
    });
    expect(summary.received).toBe(1);
    expect(uow.state.episodes.size).toBe(1);
  });

  it('debe informar fallas que no son Error', async () => {
    const summary = await ingest({ run: () => Promise.reject('texto') }).execute([
      line(rec.llegada('PAC-T01', '08:00')),
    ]);
    expect(summary.aborted).toEqual({ stage: 'PROCESSING', lineNumber: 1, message: 'texto' });
  });

  it('no debe reordenar silenciosamente por fecha_hora', async () => {
    // Recibir la llegada después del triage del mismo paciente se informa como rechazo.
    const summary = await ingest().execute([
      line(rec.triage('PAC-T05', '08:05', 3)),
      line(rec.llegada('PAC-T05', '08:00')),
    ]);
    expect(summary.results.map((r) => r.result.outcome)).toEqual(['REJECTED_STATE', 'ACCEPTED']);
  });

  it('debe informar el modo de recepción como orden aplicado', async () => {
    const summary = await ingest().execute([line(rec.llegada('PAC-T01', '08:00'))]);
    expect(summary.ordering).toEqual({ mode: 'RECEPTION' });
  });
});

describe('Ingestión: fallas de la propia fuente', () => {
  it('debe informar una falla de lectura y conservar lo ya confirmado', async () => {
    const uow = new InMemoryUnitOfWork();
    async function* source() {
      yield line(rec.llegada('PAC-T01', '08:00'));
      yield '';
      yield line(rec.llegada('PAC-T02', '08:01'));
      throw new Error('lectura interrumpida');
    }

    const summary = await ingest(uow).execute(source());

    expect(summary.aborted).toEqual({
      stage: 'SOURCE',
      lineNumber: 4,
      message: 'lectura interrumpida',
    });
    expect(summary.received).toBe(2);
    expect(summary.accepted).toBe(2);
    expect(uow.state.episodes.size).toBe(2);
    expect(uow.state.audit).toHaveLength(2);
  });

  it('debe informar una fuente que no se puede abrir', async () => {
    const unopenable: Iterable<string> = {
      [Symbol.iterator]: () => {
        throw new Error('no se pudo abrir');
      },
    };
    const summary = await ingest().execute(unopenable);
    expect(summary.aborted).toEqual({
      stage: 'SOURCE',
      lineNumber: 1,
      message: 'no se pudo abrir',
    });
    expect(summary.received).toBe(0);
  });

  it('debe cerrar la fuente cuando una falla de infraestructura detiene el stream', async () => {
    let closed = false;
    function* source() {
      try {
        yield line(rec.llegada('PAC-T01', '08:00'));
        yield line(rec.llegada('PAC-T02', '08:01'));
      } finally {
        closed = true;
      }
    }
    const summary = await ingest({ run: () => Promise.reject(new Error('caída')) }).execute(
      source(),
    );
    expect(summary.aborted).toMatchObject({ stage: 'PROCESSING', lineNumber: 1 });
    expect(closed).toBe(true);
  });

  it('no debe reemplazar la causa informada si el cierre de la fuente también falla', async () => {
    const event = line(rec.llegada('PAC-T01', '08:00'));
    const failingClose: Iterable<string> = {
      [Symbol.iterator]: () => ({
        next: () => ({ done: false, value: event }),
        return: () => {
          throw new Error('cierre fallido');
        },
      }),
    };
    const summary = await ingest({ run: () => Promise.reject(new Error('caída')) }).execute(
      failingClose,
    );
    expect(summary.aborted).toEqual({ stage: 'PROCESSING', lineNumber: 1, message: 'caída' });
  });
});

describe('Procesamiento histórico de archivo finito (orden cronológico)', () => {
  const outcomes = (summary: {
    results: readonly { lineNumber: number; result: { outcome: string } }[];
  }) => summary.results.map((r) => `${r.lineNumber}:${r.result.outcome}`);

  it('debe ordenar un desorden cronológico real y dejar evidencia del reordenamiento', async () => {
    const file = [
      line(rec.triage('PAC-T05', '08:05', 3)),
      line(rec.llegada('PAC-T05', '08:00')),
      line(rec.inicioAtencion('PAC-T05', '08:30')),
    ];

    const reception = await ingest().execute(file);
    const historical = await ingest().executeChronological(file);

    // En recepción el desorden se informa como rechazo; en modo histórico se ordena con evidencia.
    expect(outcomes(reception)).toEqual(['1:REJECTED_STATE', '2:ACCEPTED', '3:REJECTED_STATE']);
    expect(outcomes(historical)).toEqual(['2:ACCEPTED', '1:ACCEPTED', '3:ACCEPTED']);
    expect(historical.ordering).toEqual({
      mode: 'CHRONOLOGICAL',
      processingOrder: [2, 1, 3],
      movedLines: [1, 2],
      unkeyedLines: [],
    });
  });

  it('debe desempatar horas iguales por posición original, no por tipo de evento', async () => {
    const summary = await ingest().executeChronological([
      line(rec.triage('PAC-T06', '08:00', 3)),
      line(rec.llegada('PAC-T06', '08:00')),
    ]);
    expect(outcomes(summary)).toEqual(['1:REJECTED_STATE', '2:ACCEPTED']);
    expect(summary.ordering).toMatchObject({ processingOrder: [1, 2], movedLines: [] });
  });

  it('debe seguir rechazando eventos inválidos y dejar al final las líneas sin fecha_hora válida', async () => {
    const summary = await ingest().executeChronological([
      '{roto',
      line(rec.llegada('PAC-T07', '08:00')),
      JSON.stringify({
        event_id: 'EV-T999',
        paciente_id: 'PAC-T07',
        tipo: 'llegada',
        fecha_hora: 'ayer',
      }),
      line(rec.alta('PAC-T07', '08:10')), // alta sin inicio de atención
    ]);

    expect(outcomes(summary)).toEqual([
      '2:ACCEPTED',
      '4:REJECTED_STATE',
      '1:REJECTED_STRUCTURAL',
      '3:REJECTED_STRUCTURAL',
    ]);
    expect(summary.ordering).toEqual({
      mode: 'CHRONOLOGICAL',
      processingOrder: [2, 4, 1, 3],
      movedLines: [1, 2, 3, 4],
      unkeyedLines: [1, 3],
    });
  });

  it('no debe alterar la semántica de duplicados y conflictos: prevalece la primera aparición', async () => {
    const uow = new InMemoryUnitOfWork();
    const first = rec.llegada('PAC-T08', '08:10');
    const summary = await ingest(uow).executeChronological([
      line(first),
      line({ ...first, fecha_hora: '2030-01-15T07:00' }), // mismo event_id, contenido distinto y hora anterior
      line(first), // duplicado idéntico
      line(rec.llegada('PAC-T09', '08:05')),
    ]);

    expect(outcomes(summary)).toEqual(['4:ACCEPTED', '1:ACCEPTED', '2:CONFLICT', '3:DUPLICATE']);
    expect(summary).toMatchObject({
      duplicates: 1,
      conflicts: 1,
      rejectedEventIds: [first.event_id],
    });
    const episode = [...uow.state.episodes.values()].find((e) => e.patientId === 'PAC-T08');
    expect(episode?.arrivedAt.toString()).toBe('2030-01-15T08:10');
  });

  it('debe ser determinista', async () => {
    const file = [
      line(rec.inicioAtencion('PAC-T10', '09:30')),
      line(rec.triage('PAC-T10', '09:05', 2)),
      line(rec.llegada('PAC-T10', '09:00')),
    ];
    const [uowA, uowB] = [new InMemoryUnitOfWork(), new InMemoryUnitOfWork()];
    const a = await ingest(uowA).executeChronological(file);
    const b = await ingest(uowB).executeChronological(file);
    expect(b).toEqual(a);
    expect(JSON.stringify(uowB.state.audit)).toBe(JSON.stringify(uowA.state.audit));
  });

  it('no debe procesar nada si la fuente falla antes de leerse completa', async () => {
    const uow = new InMemoryUnitOfWork();
    async function* source() {
      yield line(rec.llegada('PAC-T11', '08:00'));
      throw new Error('lectura interrumpida');
    }

    const summary = await ingest(uow).executeChronological(source());

    expect(summary.aborted).toEqual({
      stage: 'SOURCE',
      lineNumber: 2,
      message: 'lectura interrumpida',
    });
    expect(summary.received).toBe(0);
    expect(summary.ordering).toMatchObject({ processingOrder: [] });
    expect(uow.state.processedEvents.size).toBe(0);
  });

  it('debe detenerse ante una falla de infraestructura conservando lo confirmado', async () => {
    const uow = new InMemoryUnitOfWork();
    let calls = 0;
    const flaky: UnitOfWork = {
      run: (work) =>
        ++calls === 2 ? Promise.reject(new Error('conexión perdida')) : uow.run(work),
    };

    const summary = await ingest(flaky).executeChronological([
      line(rec.llegada('PAC-T12', '08:30')),
      line(rec.llegada('PAC-T13', '08:00')),
      line(rec.llegada('PAC-T14', '08:15')),
    ]);

    // Orden de procesamiento: 2, 3, 1. Falla la segunda línea procesada (la 3).
    expect(summary.aborted).toEqual({
      stage: 'PROCESSING',
      lineNumber: 3,
      message: 'conexión perdida',
    });
    expect(outcomes(summary)).toEqual(['2:ACCEPTED']);
    expect(uow.state.episodes.size).toBe(1);
  });
});
