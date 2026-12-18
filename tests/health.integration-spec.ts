import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { PrismaService } from '../apps/api/src/infrastructure/persistence/prisma.service';

describe('GET /api/health (integración)', () => {
  let app: INestApplication;
  const originalEnv = { ...process.env };

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.PORT = '3000';
    process.env.API_PREFIX = 'api';
    process.env.SERVICE_NAME = 'vitalflow-api';
    process.env.LOG_LEVEL = 'silent';
    process.env.DATABASE_URL =
      process.env.DATABASE_URL ??
      'postgresql://vitalflow:vitalflow@localhost:5432/vitalflow?schema=public';

    const prismaMock = {
      $connect: jest.fn().mockResolvedValue(undefined),
      $disconnect: jest.fn().mockResolvedValue(undefined),
      $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
      enableShutdownHooks: jest.fn().mockResolvedValue(undefined),
      onModuleInit: jest.fn().mockResolvedValue(undefined),
      onModuleDestroy: jest.fn().mockResolvedValue(undefined),
    };

    const { AppModule } = await import('../apps/api/src/app.module');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue(prismaMock)
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    process.env = originalEnv;
  });

  it('devuelve payload de salud con correlation id', async () => {
    const response = await request(app.getHttpServer() as App)
      .get('/api/health')
      .set('x-correlation-id', 'test-correlation-001')
      .expect(200);

    expect(response.body).toMatchObject({
      status: 'ok',
      service: 'vitalflow-api',
      database: 'up',
    });
    expect(response.headers['x-correlation-id']).toBe('test-correlation-001');
  });
});
