import type { TransactionalPorts, UnitOfWork } from '../ports/unit-of-work.port';
import {
  DEFAULT_MAX_ATTEMPTS,
  RetryingUnitOfWork,
  TransientFailureRetriesExhaustedError,
  defaultBackoffMs,
  type RetryNotice,
} from './retrying-unit-of-work';

class TransientFailure extends Error {}
class PermanentFailure extends Error {}

const isTransient = (error: unknown): boolean => error instanceof TransientFailure;

/** Unidad de trabajo que falla según un guion y cuenta las transacciones abiertas. */
class ScriptedUnitOfWork implements UnitOfWork {
  transactions = 0;
  constructor(private readonly failures: readonly Error[]) {}

  async run<T>(work: (ports: TransactionalPorts) => Promise<T>): Promise<T> {
    const failure = this.failures[this.transactions];
    this.transactions += 1;
    const result = await work({} as TransactionalPorts);
    if (failure !== undefined) {
      throw failure;
    }
    return result;
  }
}

function retrying(inner: UnitOfWork, maxAttempts?: number) {
  const sleeps: number[] = [];
  const notices: RetryNotice[] = [];
  const uow = new RetryingUnitOfWork(inner, isTransient, {
    ...(maxAttempts === undefined ? {} : { maxAttempts }),
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    onRetry: (notice) => notices.push(notice),
  });
  return { uow, sleeps, notices };
}

describe('RetryingUnitOfWork (VF-011, Q32)', () => {
  it('sin fallas ejecuta el trabajo una sola vez', async () => {
    const inner = new ScriptedUnitOfWork([]);
    const { uow, sleeps } = retrying(inner);

    await expect(uow.run(() => Promise.resolve('ok'))).resolves.toBe('ok');
    expect(inner.transactions).toBe(1);
    expect(sleeps).toEqual([]);
  });

  it('repite el trabajo completo en una transacción nueva ante una falla transitoria', async () => {
    const inner = new ScriptedUnitOfWork([
      new TransientFailure('conflicto'),
      new TransientFailure('interbloqueo'),
    ]);
    const { uow, sleeps, notices } = retrying(inner);
    let executions = 0;

    const result = await uow.run(() => {
      executions += 1;
      return Promise.resolve(executions);
    });

    expect(result).toBe(3);
    expect(inner.transactions).toBe(3);
    expect(sleeps).toEqual([defaultBackoffMs(1), defaultBackoffMs(2)]);
    expect(notices.map((n) => [n.attempt, n.maxAttempts, (n.error as Error).message])).toEqual([
      [1, DEFAULT_MAX_ATTEMPTS, 'conflicto'],
      [2, DEFAULT_MAX_ATTEMPTS, 'interbloqueo'],
    ]);
  });

  it('funciona con las opciones por defecto', async () => {
    const inner = new ScriptedUnitOfWork([]);
    await expect(
      new RetryingUnitOfWork(inner, isTransient).run(() => Promise.resolve(7)),
    ).resolves.toBe(7);
  });

  it('no reintenta una falla no transitoria y la propaga tal cual', async () => {
    const failure = new PermanentFailure('falla de infraestructura');
    const inner = new ScriptedUnitOfWork([failure]);
    const { uow, sleeps } = retrying(inner);

    await expect(uow.run(() => Promise.resolve(1))).rejects.toBe(failure);
    expect(inner.transactions).toBe(1);
    expect(sleeps).toEqual([]);
  });

  it('una falla no transitoria tras reintentos se propaga sin más intentos', async () => {
    const failure = new PermanentFailure('fila inválida');
    const inner = new ScriptedUnitOfWork([new TransientFailure('conflicto'), failure]);
    const { uow } = retrying(inner);

    await expect(uow.run(() => Promise.resolve(1))).rejects.toBe(failure);
    expect(inner.transactions).toBe(2);
  });

  it('al agotar los intentos lanza un error explícito con la última causa', async () => {
    const last = new TransientFailure('conflicto 3');
    const inner = new ScriptedUnitOfWork([
      new TransientFailure('conflicto 1'),
      new TransientFailure('conflicto 2'),
      last,
    ]);
    const { uow, sleeps } = retrying(inner, 3);

    const error: unknown = await uow.run(() => Promise.resolve(1)).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TransientFailureRetriesExhaustedError);
    const exhausted = error as TransientFailureRetriesExhaustedError;
    expect(exhausted.attempts).toBe(3);
    expect(exhausted.lastError).toBe(last);
    expect(exhausted.message).toContain('3 veces');
    expect(exhausted.message).toContain('conflicto 3');
    expect(inner.transactions).toBe(3);
    expect(sleeps).toHaveLength(2);
  });

  it('con un solo intento no reintenta', async () => {
    const inner = new ScriptedUnitOfWork([new TransientFailure('conflicto')]);
    const { uow } = retrying(inner, 1);

    await expect(uow.run(() => Promise.resolve(1))).rejects.toBeInstanceOf(
      TransientFailureRetriesExhaustedError,
    );
    expect(inner.transactions).toBe(1);
  });

  it('el mensaje describe causas que no son Error', async () => {
    const inner: UnitOfWork = { run: () => Promise.reject('texto') };
    const uow = new RetryingUnitOfWork(inner, () => true, {
      maxAttempts: 1,
      sleep: () => Promise.resolve(),
    });

    await expect(uow.run(() => Promise.resolve(1))).rejects.toThrow('última causa: texto');
  });

  it('rechaza una cantidad de intentos inválida', () => {
    const inner = new ScriptedUnitOfWork([]);
    for (const maxAttempts of [0, -1, 1.5, Number.NaN]) {
      expect(() => new RetryingUnitOfWork(inner, isTransient, { maxAttempts })).toThrow(RangeError);
    }
  });

  it('la espera por defecto crece exponencialmente con tope', () => {
    expect([1, 2, 3, 4, 5, 6, 10].map(defaultBackoffMs)).toEqual([10, 20, 40, 80, 160, 200, 200]);
  });

  it('por defecto espera con un temporizador real', async () => {
    const inner = new ScriptedUnitOfWork([new TransientFailure('conflicto')]);
    const uow = new RetryingUnitOfWork(inner, isTransient, { backoffMs: () => 1 });

    await expect(uow.run(() => Promise.resolve('ok'))).resolves.toBe('ok');
    expect(inner.transactions).toBe(2);
  });
});
