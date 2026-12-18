import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  dropTestSchema,
  describeWithDatabase,
  migrateDeploy,
  newClient,
  newSchemaName,
  PRISMA_CLI,
  PRISMA_DIR,
  urlForSchema,
} from './test-database';

/** Migración vigente al cierre de VF-003 (develop `486b93e`). */
const FOUNDATION_MIGRATION = '20260316180000_init_foundation';
/** Migración vigente al cierre de VF-004 (develop `43d83dd`). */
const VF004_MIGRATION = '20261216120000_vf004_processed_events';
/** Migración vigente al cierre de VF-005 a VF-007 (develop `9871526`). */
const VF005_MIGRATION = '20261216180000_vf005_patient_episodes_audit';
const VF008_MIGRATION = '20261217090000_vf008_saturation_alerts';
const VF012_MIGRATION = '20261217150000_vf012_audit_trail_indexes';
const VF021_MIGRATION = '20261217200000_vf021_bed_assignments';
const ALL_MIGRATIONS = [
  FOUNDATION_MIGRATION,
  VF004_MIGRATION,
  VF005_MIGRATION,
  VF008_MIGRATION,
  VF012_MIGRATION,
  VF021_MIGRATION,
];

/** Copia del directorio Prisma con solo las migraciones indicadas (estado anterior a VF-004). */
function prismaDirWith(migrations: readonly string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'vitalflow-prisma-'));
  cpSync(resolve(PRISMA_DIR, 'schema.prisma'), join(dir, 'schema.prisma'));
  cpSync(
    resolve(PRISMA_DIR, 'migrations', 'migration_lock.toml'),
    join(dir, 'migrations', 'migration_lock.toml'),
  );
  for (const name of migrations) {
    cpSync(resolve(PRISMA_DIR, 'migrations', name), join(dir, 'migrations', name), {
      recursive: true,
    });
  }
  return dir;
}

/** `prisma migrate diff` entre la base migrada y `schema.prisma`; código 0 = sin diferencias. */
function schemaDriftExitCode(url: string): number {
  try {
    execFileSync(
      process.execPath,
      [
        PRISMA_CLI,
        'migrate',
        'diff',
        '--from-url',
        url,
        '--to-schema-datamodel',
        resolve(PRISMA_DIR, 'schema.prisma'),
        '--exit-code',
      ],
      { encoding: 'utf8', stdio: 'pipe' },
    );
    return 0;
  } catch (error) {
    return (error as { status?: number }).status ?? -1;
  }
}

async function appliedMigrations(url: string): Promise<string[]> {
  const client = newClient(url);
  try {
    const rows = await client.$queryRaw<{ migration_name: string }[]>`
      SELECT migration_name FROM _prisma_migrations
      WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
      ORDER BY migration_name`;
    return rows.map((r) => r.migration_name);
  } finally {
    await client.$disconnect();
  }
}

describeWithDatabase('Migraciones Prisma (VF-004 / VF-005)', (baseUrl) => {
  const schemas: string[] = [];
  const tempDirs: string[] = [];

  const isolatedUrl = () => {
    const schema = newSchemaName();
    schemas.push(schema);
    return urlForSchema(baseUrl(), schema);
  };

  afterAll(async () => {
    for (const schema of schemas) {
      await dropTestSchema(baseUrl(), schema);
    }
    for (const dir of tempDirs) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('debe aplicarse sobre una base limpia y reproducir exactamente schema.prisma', async () => {
    const url = isolatedUrl();
    migrateDeploy(url);

    expect(await appliedMigrations(url)).toEqual(ALL_MIGRATIONS);
    expect(schemaDriftExitCode(url)).toBe(0);
  });

  it('debe aplicarse de forma incremental desde el estado de VF-003 conservando los datos', async () => {
    const url = isolatedUrl();
    const vf003Dir = prismaDirWith([FOUNDATION_MIGRATION]);
    tempDirs.push(vf003Dir);
    migrateDeploy(url, vf003Dir);
    expect(await appliedMigrations(url)).toEqual([FOUNDATION_MIGRATION]);

    const before = newClient(url);
    try {
      await before.systemHealthCheck.create({ data: { id: 'vf003-dato', status: 'ok' } });
    } finally {
      await before.$disconnect();
    }

    migrateDeploy(url);

    const after = newClient(url);
    try {
      expect(await appliedMigrations(url)).toEqual(ALL_MIGRATIONS);
      expect(
        await after.systemHealthCheck.findUnique({ where: { id: 'vf003-dato' } }),
      ).toMatchObject({ status: 'ok' });
      expect(await after.processedEvent.count()).toBe(0);
      expect(await after.patientEpisode.count()).toBe(0);
    } finally {
      await after.$disconnect();
    }
    expect(schemaDriftExitCode(url)).toBe(0);
  });

  it('debe aplicarse de forma incremental desde el estado de VF-004 conservando los eventos procesados', async () => {
    const url = isolatedUrl();
    const vf004Dir = prismaDirWith([FOUNDATION_MIGRATION, VF004_MIGRATION]);
    tempDirs.push(vf004Dir);
    migrateDeploy(url, vf004Dir);
    expect(await appliedMigrations(url)).toEqual([FOUNDATION_MIGRATION, VF004_MIGRATION]);

    const before = newClient(url);
    try {
      await before.$executeRaw`
        INSERT INTO processed_events (event_id, patient_id, occurred_at, fingerprint, outcome)
        VALUES ('EV-T001', 'PAC-T01', '2030-01-15 08:00', 'huella', 'ACCEPTED')`;
    } finally {
      await before.$disconnect();
    }

    migrateDeploy(url);

    const after = newClient(url);
    try {
      expect(await appliedMigrations(url)).toEqual(ALL_MIGRATIONS);
      expect(
        await after.processedEvent.findUnique({ where: { eventId: 'EV-T001' } }),
      ).toMatchObject({ fingerprint: 'huella', outcome: 'ACCEPTED' });
      expect(await after.patientEpisode.count()).toBe(0);
      expect(await after.auditEntry.count()).toBe(0);
    } finally {
      await after.$disconnect();
    }
    expect(schemaDriftExitCode(url)).toBe(0);
  });

  it('debe aplicarse de forma incremental desde el estado de VF-007 conservando episodios y auditoría', async () => {
    const url = isolatedUrl();
    const vf007Dir = prismaDirWith([FOUNDATION_MIGRATION, VF004_MIGRATION, VF005_MIGRATION]);
    tempDirs.push(vf007Dir);
    migrateDeploy(url, vf007Dir);

    const before = newClient(url);
    try {
      await before.$executeRaw`
        INSERT INTO patient_episodes (patient_id, status, arrived_at)
        VALUES ('PAC-T01', 'AWAITING_TRIAGE', '2030-01-15 08:00')`;
      await before.$executeRaw`
        INSERT INTO audit_entries (kind, at, reason, details)
        VALUES ('STATE_CHANGED', '2030-01-15 08:00', 'prueba', '{}')`;
    } finally {
      await before.$disconnect();
    }

    migrateDeploy(url);

    const after = newClient(url);
    try {
      expect(await appliedMigrations(url)).toEqual(ALL_MIGRATIONS);
      expect(await after.patientEpisode.count()).toBe(1);
      expect(await after.auditEntry.count()).toBe(1);
      expect(await after.saturationAlert.count()).toBe(0);
    } finally {
      await after.$disconnect();
    }
    expect(schemaDriftExitCode(url)).toBe(0);
  });

  it('debe aplicarse de forma incremental desde el estado de VF-011 conservando la auditoría', async () => {
    const url = isolatedUrl();
    const vf011Dir = prismaDirWith([
      FOUNDATION_MIGRATION,
      VF004_MIGRATION,
      VF005_MIGRATION,
      VF008_MIGRATION,
    ]);
    tempDirs.push(vf011Dir);
    migrateDeploy(url, vf011Dir);

    const before = newClient(url);
    try {
      await before.$executeRaw`
        INSERT INTO audit_entries (kind, at, patient_id, reason, details)
        VALUES ('STATE_CHANGED', '2030-01-15 08:00', 'PAC-T01', 'prueba', '{}')`;
    } finally {
      await before.$disconnect();
    }

    migrateDeploy(url);

    const after = newClient(url);
    try {
      expect(await appliedMigrations(url)).toEqual(ALL_MIGRATIONS);
      expect(await after.auditEntry.count({ where: { patientId: 'PAC-T01' } })).toBe(1);
    } finally {
      await after.$disconnect();
    }
    expect(schemaDriftExitCode(url)).toBe(0);
  });

  it('debe aplicarse de forma incremental desde el estado de VF-020 previo a VF-021 conservando datos', async () => {
    const url = isolatedUrl();
    const beforeDir = prismaDirWith(ALL_MIGRATIONS.filter((m) => m !== VF021_MIGRATION));
    tempDirs.push(beforeDir);
    migrateDeploy(url, beforeDir);

    const before = newClient(url);
    try {
      await before.$executeRaw`
        INSERT INTO audit_entries (kind, at, patient_id, reason, details)
        VALUES ('STATE_CHANGED', '2030-01-15 08:00', 'PAC-T02', 'prueba', '{}')`;
    } finally {
      await before.$disconnect();
    }

    migrateDeploy(url);

    const after = newClient(url);
    try {
      expect(await appliedMigrations(url)).toEqual(ALL_MIGRATIONS);
      expect(await after.auditEntry.count({ where: { patientId: 'PAC-T02' } })).toBe(1);
      expect(await after.bedAssignment.count()).toBe(0);
    } finally {
      await after.$disconnect();
    }
    expect(schemaDriftExitCode(url)).toBe(0);
  });

  it('debe ser reproducible: reaplicar no tiene migraciones pendientes', () => {
    const url = isolatedUrl();
    migrateDeploy(url);
    expect(migrateDeploy(url)).toMatch(/No pending migrations to apply/);
  });
});
