import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TriageCategory } from '../../domain/value-objects/triage-category';
import { loadTargetTimePolicy, TargetTimesConfigError } from './target-times.loader';

describe('Carga de tiempos objetivo', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vitalflow-targets-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const write = (name: string, content: string) => {
    const file = join(dir, name);
    writeFileSync(file, content, 'utf8');
    return file;
  };

  it('debe construir la política desde un archivo válido', () => {
    const file = write(
      'ok.json',
      JSON.stringify({ unidad: 'min', objetivo: { C1: 0, C2: 15, C3: 45, C4: 90, C5: 180 } }),
    );
    const policy = loadTargetTimePolicy(file);
    expect(policy.targetMinutesFor(TriageCategory.of(4))).toBe(90);
  });

  it('debe rechazar un archivo que no cumple el contrato', () => {
    const file = write('bad.json', JSON.stringify({ objetivo: { C1: -1 } }));
    expect(() => loadTargetTimePolicy(file)).toThrow(TargetTimesConfigError);
    expect(() => loadTargetTimePolicy(write('array.json', '[]'))).toThrow(/NOT_AN_OBJECT:-/);
  });

  it('debe rechazar JSON inválido o un archivo inexistente', () => {
    expect(() => loadTargetTimePolicy(write('broken.json', '{'))).toThrow(/no se pudo leer/);
    expect(() => loadTargetTimePolicy(join(dir, 'no-existe.json'))).toThrow(/no se pudo leer/);
  });
});
