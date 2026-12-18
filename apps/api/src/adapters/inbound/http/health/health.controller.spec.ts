import { HealthController } from './health.controller';
import { HealthService } from './health.service';

describe('HealthController', () => {
  it('delega en HealthService', async () => {
    const healthService = {
      check: jest.fn().mockResolvedValue({
        status: 'ok',
        service: 'vitalflow-api',
        timestamp: '2026-03-16T00:00:00.000Z',
        database: 'up',
      }),
    } as unknown as HealthService;

    const controller = new HealthController(healthService);
    const result = await controller.getHealth();

    expect(healthService.check).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('ok');
  });
});
