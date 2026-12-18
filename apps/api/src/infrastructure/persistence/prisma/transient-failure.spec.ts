import { Prisma } from '@prisma/client';
import { ConcurrentBedAssignmentModificationError } from './prisma-bed-assignment.store';
import { ConcurrentEpisodeModificationError } from './prisma-patient-episode.repository';
import { isTransientPersistenceFailure } from './transient-failure';

const clientVersion = 'test';
const known = (code: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError('falla', {
    code,
    clientVersion,
    ...(meta === undefined ? {} : { meta }),
  });
const unknownWith = (sqlState: string) =>
  new Prisma.PrismaClientUnknownRequestError(
    `Invalid invocation: Error occurred during query execution:\nConnectorError(ConnectorError { user_facing_error: None, kind: QueryError(PostgresError { code: "${sqlState}", message: "x", severity: "ERROR", detail: None, column: None, hint: None }), transient: false })`,
    { clientVersion },
  );

describe('isTransientPersistenceFailure (VF-011, Q32)', () => {
  it('el conflicto optimista o la creación concurrente del episodio es transitorio', () => {
    expect(
      isTransientPersistenceFailure(new ConcurrentEpisodeModificationError('PAC-X', 'versión 1')),
    ).toBe(true);
  });

  it('el conflicto optimista del registro de asignación de box es transitorio (VF-021)', () => {
    expect(
      isTransientPersistenceFailure(
        new ConcurrentBedAssignmentModificationError('PAC-X', 'versión 1'),
      ),
    ).toBe(true);
  });

  it('P2034 (conflicto de escritura o interbloqueo) es transitorio', () => {
    expect(isTransientPersistenceFailure(known('P2034'))).toBe(true);
  });

  it.each(['40001', '40P01'])('P2010 con SQLSTATE %s es transitorio', (code) => {
    expect(isTransientPersistenceFailure(known('P2010', { code }))).toBe(true);
  });

  it.each([
    ['P2010 con otro SQLSTATE', known('P2010', { code: '23505' })],
    ['P2010 sin SQLSTATE', known('P2010')],
    ['P2002 (restricción única)', known('P2002', { target: ['at'] })],
    ['P2028 (tiempo de la transacción)', known('P2028')],
  ])('%s no es transitorio', (_label, error) => {
    expect(isTransientPersistenceFailure(error)).toBe(false);
  });

  it.each(['40001', '40P01'])(
    'error desconocido de Prisma con SQLSTATE %s es transitorio',
    (code) => {
      expect(isTransientPersistenceFailure(unknownWith(code))).toBe(true);
    },
  );

  it('error desconocido de Prisma con otro SQLSTATE o sin código no es transitorio', () => {
    expect(isTransientPersistenceFailure(unknownWith('23514'))).toBe(false);
    expect(
      isTransientPersistenceFailure(
        new Prisma.PrismaClientUnknownRequestError('falla sin código', { clientVersion }),
      ),
    ).toBe(false);
  });

  it('otros errores no son transitorios', () => {
    expect(isTransientPersistenceFailure(new Error('deadlock detected 40P01'))).toBe(false);
    expect(isTransientPersistenceFailure('40P01')).toBe(false);
    expect(isTransientPersistenceFailure(null)).toBe(false);
  });
});
