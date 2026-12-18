import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { PrismaClient } from '@prisma/client';

/**
 * Base de datos de pruebas aislada para VF-004.
 *
 * Cada suite crea un esquema propio `vf_test_<aleatorio>` en el PostgreSQL configurado, aplica las
 * migraciones versionadas con `prisma migrate deploy` y al final elimina **solo ese esquema**. No
 * toca `public` ni otros esquemas, no borra volúmenes y no usa `prisma migrate reset`.
 *
 * Disponibilidad:
 * - Se usa `DATABASE_URL` del entorno o, si falta, la de `.env` en la raíz (solo esa variable).
 * - En CI (`CI=true`) o con `VITALFLOW_REQUIRE_DB=1` la base es obligatoria: si falta, la suite falla.
 * - Fuera de CI, sin URL o con `VITALFLOW_SKIP_DB_TESTS=1`, la suite se omite con un aviso visible.
 * - Si hay URL pero la base no responde, la suite falla: no se omite en silencio.
 */
const ROOT = resolve(__dirname, '..', '..');
export const PRISMA_CLI = resolve(ROOT, 'node_modules', 'prisma', 'build', 'index.js');
export const PRISMA_DIR = resolve(ROOT, 'prisma');
const SCHEMA_NAME = /^vf_test_[a-z0-9_]+$/;

export type DatabaseAvailability =
  | { readonly mode: 'run'; readonly baseUrl: string }
  | { readonly mode: 'skip'; readonly reason: string };

export function databaseAvailability(): DatabaseAvailability {
  const required = process.env['CI'] === 'true' || process.env['VITALFLOW_REQUIRE_DB'] === '1';
  const optOut = process.env['VITALFLOW_SKIP_DB_TESTS'] === '1';
  if (optOut && required) {
    throw new Error(
      'VITALFLOW_SKIP_DB_TESTS no está permitido cuando la base es obligatoria (CI).',
    );
  }
  if (optOut) {
    return { mode: 'skip', reason: 'VITALFLOW_SKIP_DB_TESTS=1' };
  }
  const baseUrl = process.env['DATABASE_URL'] ?? databaseUrlFromDotEnv();
  if (baseUrl !== undefined && baseUrl !== '') {
    return { mode: 'run', baseUrl };
  }
  if (required) {
    throw new Error('DATABASE_URL es obligatoria para las pruebas de persistencia en CI.');
  }
  return { mode: 'skip', reason: 'sin DATABASE_URL (entorno ni .env)' };
}

/** `describe` real o `describe.skip` con aviso explícito. */
export function describeWithDatabase(name: string, body: (baseUrl: () => string) => void): void {
  const availability = databaseAvailability();
  if (availability.mode === 'skip') {
    console.warn(`[VF-004] Pruebas de PostgreSQL omitidas (${availability.reason}): ${name}`);
    describe.skip(name, () => body(() => ''));
    return;
  }
  describe(name, () => body(() => availability.baseUrl));
}

function databaseUrlFromDotEnv(): string | undefined {
  const file = resolve(ROOT, '.env');
  return existsSync(file) ? parseEnv(readFileSync(file, 'utf8'))['DATABASE_URL'] : undefined;
}

export function urlForSchema(baseUrl: string, schema: string): string {
  const url = new URL(baseUrl);
  url.searchParams.set('schema', schema);
  return url.toString();
}

export function newSchemaName(): string {
  return `vf_test_${randomBytes(6).toString('hex')}`;
}

/** Aplica las migraciones versionadas de `prismaDir` sobre el esquema de `url`. */
export function migrateDeploy(url: string, prismaDir = PRISMA_DIR): string {
  return execFileSync(
    process.execPath,
    [PRISMA_CLI, 'migrate', 'deploy', '--schema', resolve(prismaDir, 'schema.prisma')],
    { env: { ...process.env, DATABASE_URL: url }, encoding: 'utf8', stdio: 'pipe' },
  );
}

export function newClient(url: string): PrismaClient {
  return new PrismaClient({ datasources: { db: { url } } });
}

/** Elimina un esquema de prueba creado por esta suite. Rechaza cualquier otro nombre. */
export async function dropTestSchema(baseUrl: string, schema: string): Promise<void> {
  if (!SCHEMA_NAME.test(schema)) {
    throw new Error(`Esquema no permitido para eliminar: ${schema}`);
  }
  const admin = newClient(baseUrl);
  try {
    await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  } finally {
    await admin.$disconnect();
  }
}

/** Esquema aislado con todas las migraciones aplicadas. */
export async function createMigratedSchema(
  baseUrl: string,
): Promise<{ schema: string; url: string }> {
  const schema = newSchemaName();
  const url = urlForSchema(baseUrl, schema);
  migrateDeploy(url);
  return { schema, url };
}
