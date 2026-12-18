import { ConfigService } from '@nestjs/config';
import { HealthService } from './health.service';
import { PrismaService } from '../../../../infrastructure/persistence/prisma.service';

describe('HealthService', () => {
  const configService = {
    get: jest.fn().mockReturnValue('vitalflow-api'),
  } as unknown as ConfigService;

  it('retorna ok cuando la base de datos responde', async () => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
    } as unknown as PrismaService;

    const service = new HealthService(prisma, configService as never);
    const result = await service.check();

    expect(result.status).toBe('ok');
    expect(result.database).toBe('up');
    expect(result.service).toBe('vitalflow-api');
    expect(result.timestamp).toBeDefined();
  });

  it('retorna degraded cuando la base de datos no está disponible', async () => {
    const prisma = {
      $queryRaw: jest.fn().mockRejectedValue(new Error('connection refused')),
    } as unknown as PrismaService;

    const service = new HealthService(prisma, configService as never);
    const result = await service.check();

    expect(result.status).toBe('degraded');
    expect(result.database).toBe('down');
  });
});
