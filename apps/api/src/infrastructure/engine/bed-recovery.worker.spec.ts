import type { ConfigService } from '@nestjs/config';
import type { EmergencyEngine } from '../../application/engine/emergency-engine';
import type { AppConfig } from '../../config/configuration';
import { BedRecoveryWorker, nextBackoffMs } from './bed-recovery.worker';

describe('BedRecoveryWorker (recuperación ante caída prolongada)', () => {
  function createConfig(baseMs: number, maxMs: number): ConfigService<AppConfig, true> {
    return {
      get: (key: keyof AppConfig) => {
        if (key === 'bedRecoveryIntervalMs') return baseMs;
        if (key === 'bedRecoveryMaxBackoffMs') return maxMs;
        return '';
      },
    } as unknown as ConfigService<AppConfig, true>;
  }

  it('calcula backoff exponencial acotado al máximo configurado', () => {
    expect(nextBackoffMs(1000, 10_000, 0)).toBe(1000);
    expect(nextBackoffMs(1000, 10_000, 1)).toBe(2000);
    expect(nextBackoffMs(1000, 10_000, 2)).toBe(4000);
    expect(nextBackoffMs(1000, 10_000, 4)).toBe(10_000);
  });

  it('no llama a reconcilePendingBeds si no hay pacientes pendientes', async () => {
    const engine = {
      listPendingBedAssignments: jest.fn().mockResolvedValue([]),
      reconcilePendingBeds: jest.fn(),
    } as unknown as EmergencyEngine;

    const worker = new BedRecoveryWorker(engine, createConfig(5000, 60_000));
    const next = await worker.runOnce();

    expect(next).toBe(5000);
    expect(engine.reconcilePendingBeds).not.toHaveBeenCalled();
  });

  it('aumenta el backoff si el sistema sigue caído y lo reinicia al recuperarse', async () => {
    const pendingItem = { patientId: 'PAC-1' };
    const engine = {
      listPendingBedAssignments: jest.fn().mockResolvedValue([pendingItem]),
      reconcilePendingBeds: jest
        .fn()
        .mockRejectedValueOnce(new Error('503'))
        .mockResolvedValueOnce({
          reconciled: [],
          retriedAssigned: [],
          remainingPending: [pendingItem],
        })
        .mockResolvedValueOnce({
          reconciled: [],
          retriedAssigned: [{ patientId: 'PAC-1', box: 'BOX-1' }],
          remainingPending: [],
        }),
    } as unknown as EmergencyEngine;

    const worker = new BedRecoveryWorker(engine, createConfig(1000, 8000));

    expect(await worker.runOnce()).toBe(2000);
    expect(await worker.runOnce()).toBe(4000);
    expect(await worker.runOnce()).toBe(1000);
  });
});
