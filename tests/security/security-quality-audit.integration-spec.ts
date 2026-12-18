import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const ROOT = resolve(__dirname, '..', '..');

function collectTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist' || entry === 'coverage') {
        continue;
      }
      results.push(...collectTsFiles(full));
    } else if (entry.endsWith('.ts')) {
      results.push(full);
    }
  }
  return results;
}

/**
 * Auditoría automatizada de seguridad, fronteras hexagonales e higiene del repositorio (VF-018).
 */
describe('Auditoría de seguridad, arquitectura e higiene de código (VF-018)', () => {
  it('mantiene el dominio y paquetes compartidos libres de imports de NestJS y Prisma (ADR-001)', () => {
    const domainFiles = [
      ...collectTsFiles(resolve(ROOT, 'apps', 'api', 'src', 'domain')),
      ...collectTsFiles(resolve(ROOT, 'packages', 'shared', 'src')),
    ];
    const forbidden = /from\s+['"](?:@nestjs\/|@prisma\/|prisma)/;
    const violations = domainFiles
      .filter((file) => forbidden.test(readFileSync(file, 'utf8')))
      .map((file) => relative(ROOT, file));
    expect(violations).toEqual([]);
  });

  it('mantiene la capa de aplicación libre de imports de NestJS y @prisma/client (ADR-001)', () => {
    const appFiles = collectTsFiles(resolve(ROOT, 'apps', 'api', 'src', 'application'));
    const forbidden = /from\s+['"](?:@nestjs\/|@prisma\/client)/;
    const violations = appFiles
      .filter((file) => forbidden.test(readFileSync(file, 'utf8')))
      .map((file) => relative(ROOT, file));
    expect(violations).toEqual([]);
  });

  it('prohíbe any, @ts-ignore, @ts-expect-error y eslint-disable en código de producción', () => {
    const prodFiles = [
      ...collectTsFiles(resolve(ROOT, 'apps')),
      ...collectTsFiles(resolve(ROOT, 'packages')),
    ].filter((file) => !file.endsWith('.spec.ts'));
    const forbidden = /:\s*any\b|\bas\s+any\b|@ts-ignore|@ts-expect-error|eslint-disable/;
    const violations = prodFiles
      .filter((file) => forbidden.test(readFileSync(file, 'utf8')))
      .map((file) => relative(ROOT, file));
    expect(violations).toEqual([]);
  });

  it('garantiza que no existan secretos, rutas personales ni artefactos oficiales rastreados en Git', () => {
    const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '');

    const forbiddenTracked = tracked.filter(
      (file) =>
        (file.startsWith('data/official/') && file !== 'data/official/README.md') ||
        file.startsWith('docs/local/') ||
        file === '.env',
    );
    expect(forbiddenTracked).toEqual([]);

    const secretOrPersonalPath =
      /C:\\Users\\|\/Users\/[A-Za-z0-9._-]+\/|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/;
    const textFiles = tracked.filter(
      (file) =>
        /\.(ts|js|mjs|json|md|yml|yaml|prisma|sql)$/.test(file) &&
        file !== 'package-lock.json' &&
        file !== 'tests/security/security-quality-audit.integration-spec.ts',
    );
    const leaks = textFiles.filter((file) =>
      secretOrPersonalPath.test(readFileSync(resolve(ROOT, file), 'utf8')),
    );
    expect(leaks).toEqual([]);
  });
});
