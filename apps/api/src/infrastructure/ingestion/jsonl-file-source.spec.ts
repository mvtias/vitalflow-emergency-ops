import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IngestEventStreamUseCase } from '../../application/events/ingest-event-stream.use-case';
import { ProcessEmergencyEventUseCase } from '../../application/events/process-emergency-event.use-case';
import { ClinicalTime } from '../../domain/value-objects/clinical-time';
import { ManualClock } from '../clock/manual-clock';
import { InMemoryUnitOfWork } from '../persistence/in-memory/in-memory-unit-of-work';
import { readJsonlLines } from './jsonl-file-source';

describe('Fuente JSONL desde archivo', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vitalflow-jsonl-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('debe entregar las líneas en orden, tolerando CRLF y líneas vacías', async () => {
    const file = join(dir, 'eventos.jsonl');
    writeFileSync(file, '{"a":1}\r\n\r\n{"b":2}\n', 'utf8');
    const lines: string[] = [];
    for await (const line of readJsonlLines(file)) {
      lines.push(line);
    }
    expect(lines).toEqual(['{"a":1}', '', '{"b":2}']);
  });

  it('debe propagar al consumidor el error de un archivo inexistente', async () => {
    const read = async () => {
      for await (const line of readJsonlLines(join(dir, 'no-existe.jsonl'))) {
        void line;
      }
    };
    await expect(read()).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('debe informarse como falla de la fuente al ingerir, sin procesar líneas', async () => {
    const ingest = new IngestEventStreamUseCase(
      new ProcessEmergencyEventUseCase(
        new InMemoryUnitOfWork(),
        new ManualClock(ClinicalTime.parse('2030-01-15T12:00')),
      ),
    );
    const summary = await ingest.execute(readJsonlLines(join(dir, 'no-existe.jsonl')));
    expect(summary.aborted).toMatchObject({ stage: 'SOURCE', lineNumber: 1 });
    expect(summary.received).toBe(0);
  });
});
