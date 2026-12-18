import type { INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { App } from 'supertest/types';
import {
  createBedsSimulatorServer,
  createSilentLogger,
  type BedsSimulatorServerHandle,
} from '../../apps/beds-simulator/src/index';
import { PrismaService } from '../../apps/api/src/infrastructure/persistence/prisma.service';
import {
  createMigratedSchema,
  describeWithDatabase,
  dropTestSchema,
  newClient,
} from '../persistence/test-database';

/**
 * Superficie HTTP del motor (VF-022) de extremo a extremo: Nest + controladores + casos de uso +
 * PostgreSQL 16 real (esquema aislado) + simulador de camas HTTP real en loopback.
 * Se omite fuera de CI si no hay `DATABASE_URL` (misma regla que las pruebas de persistencia).
 */
const SUITE = 'API HTTP del motor de operaciones (VF-022)';
const ENV_KEYS = [
  'NODE_ENV',
  'LOG_LEVEL',
  'DATABASE_URL',
  'BEDS_SIMULATOR_URL',
  'TARGET_TIMES_FILE',
] as const;

const PATIENT = 'PAC-HTTP-01';

function suite(baseUrl: () => string): void {
  let app: INestApplication;
  let client: PrismaClient;
  let simulator: BedsSimulatorServerHandle;
  let schema: string;
  const originalEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};

  beforeAll(async () => {
    const created = await createMigratedSchema(baseUrl());
    schema = created.schema;
    client = newClient(created.url);

    simulator = createBedsSimulatorServer({
      logger: createSilentLogger(),
      delay: () => Promise.resolve(),
      config: {
        host: '127.0.0.1',
        port: 0,
        fastMode: true,
        failureRate: 0,
        minLatencyMs: 0,
        maxLatencyMs: 0,
      },
    });
    const { url: bedsUrl } = await simulator.start();

    for (const key of ENV_KEYS) {
      originalEnv[key] = process.env[key];
    }
    process.env.NODE_ENV = 'test';
    process.env.LOG_LEVEL = 'silent';
    process.env.DATABASE_URL = created.url;
    process.env.BEDS_SIMULATOR_URL = bedsUrl;
    // Sin archivo oficial explícito: la composición usa los valores de ejemplo del desafío.
    process.env.TARGET_TIMES_FILE = '';

    // Importación diferida: la configuración de Nest se lee al cargar el módulo raíz.
    const { AppModule } = await import('../../apps/api/src/app.module');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(client)
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await client?.$disconnect();
    await simulator?.close();
    await dropTestSchema(baseUrl(), schema);
    for (const key of ENV_KEYS) {
      const value = originalEnv[key];
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  const http = () => request(app.getHttpServer() as App);

  it('documenta todos los endpoints del motor en OpenAPI (Swagger)', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('VitalFlow').setVersion('1.0.0').build(),
    );
    expect(Object.keys(document.paths)).toEqual(
      expect.arrayContaining([
        '/api/events',
        '/api/queue',
        '/api/escalations/evaluate',
        '/api/beds/assign',
        '/api/beds/pending',
        '/api/beds/reconcile',
        '/api/alerts/saturation',
        '/api/audit',
        '/api/health',
      ]),
    );
  });

  it('POST /api/events: acepta llegada y triage, y responde DUPLICATE sin efectos', async () => {
    const arrival = {
      event_id: 'EV-HTTP-001',
      paciente_id: PATIENT,
      tipo: 'llegada',
      fecha_hora: '2030-05-10T08:00',
    };
    await http().post('/api/events').send(arrival).expect(201);

    const triage = await http()
      .post('/api/events')
      .send({
        event_id: 'EV-HTTP-002',
        paciente_id: PATIENT,
        tipo: 'triage',
        categoria: 4,
        fecha_hora: '2030-05-10T08:05',
      })
      .expect(201);
    expect(triage.body).toMatchObject({ outcome: 'ACCEPTED' });

    const duplicate = await http().post('/api/events').send(arrival).expect(200);
    expect(duplicate.body).toMatchObject({ outcome: 'DUPLICATE' });
  });

  it('POST /api/events: rechaza con 422 y audita un evento estructural y uno de ciclo de vida', async () => {
    const structural = await http().post('/api/events').send({ foo: 1 }).expect(422);
    expect(structural.body).toMatchObject({ outcome: 'REJECTED_STRUCTURAL' });

    const lifecycle = await http()
      .post('/api/events')
      .send({
        event_id: 'EV-HTTP-009',
        paciente_id: 'PAC-HTTP-09',
        tipo: 'alta',
        fecha_hora: '2030-05-10T08:10',
      })
      .expect(422);
    expect(lifecycle.body).toMatchObject({
      outcome: 'REJECTED_STATE',
      code: 'INVALID_TRANSITION',
    });
  });

  it('GET /api/queue: evalúa la cola en la hora indicada y calcula la espera', async () => {
    const response = await http().get('/api/queue').query({ at: '2030-05-10T08:30' }).expect(200);

    expect(response.body).toMatchObject({ evaluatedAt: '2030-05-10T08:30', totalWaiting: 1 });
    expect(response.body.items[0]).toMatchObject({
      position: 1,
      patientId: PATIENT,
      originalCategory: 'C4',
      waitingMinutes: 25,
      targetMinutes: 120,
      targetExceeded: false,
    });
  });

  it('GET /api/queue: distingue formato inválido (400) de fecha inexistente (422)', async () => {
    await http().get('/api/queue').query({ at: '08:30' }).expect(400);
    const impossible = await http().get('/api/queue').query({ at: '2030-02-31T10:00' }).expect(422);
    expect(impossible.body).toMatchObject({ code: 'INVALID_TIMESTAMP' });
  });

  it('POST /api/escalations/evaluate: escala C4 a C3 con espera mayor al doble del objetivo', async () => {
    const response = await http()
      .post('/api/escalations/evaluate')
      .send({ at: '2030-05-10T12:10' })
      .expect(200);

    expect(response.body).toMatchObject({ appliedCount: 1 });
    expect(response.body.escalated[0]).toMatchObject({
      patientId: PATIENT,
      fromCategory: 'C4',
      toCategory: 'C3',
      waitingMinutes: 245,
      thresholdMinutes: 240,
    });
  });

  it('POST /api/beds/assign: asigna box con la misma clave y no duplica al repetir', async () => {
    const first = await http().post('/api/beds/assign').send({ paciente_id: PATIENT }).expect(200);
    expect(first.body).toMatchObject({
      paciente_id: PATIENT,
      status: 'ASSIGNED',
      attempts: 1,
      idempotencyKey: `asignacion-${PATIENT}`,
    });

    const repeated = await http()
      .post('/api/beds/assign')
      .send({ paciente_id: PATIENT })
      .expect(200);
    expect(repeated.body.box).toBe(first.body.box);
  });

  it('POST /api/beds/assign: valida el cuerpo antes de llamar al sistema de camas', async () => {
    await http().post('/api/beds/assign').send({}).expect(400);
  });

  it('GET /api/beds/pending y POST /api/beds/reconcile: listan pendientes y reconcilian sin errores', async () => {
    const pending = await http().get('/api/beds/pending').expect(200);
    expect(pending.body).toEqual({ total: 0, pending: [] });

    const reconciled = await http()
      .post('/api/beds/reconcile')
      .send({ retryUnresolved: true })
      .expect(200);
    expect(reconciled.body).toMatchObject({
      reconciledCount: 0,
      retriedAssignedCount: 0,
      remainingPendingCount: 0,
    });
  });

  it('GET /api/alerts/saturation: lista alertas (vacía con pocos pacientes C3)', async () => {
    const response = await http().get('/api/alerts/saturation').expect(200);
    expect(response.body).toEqual({ total: 0, alerts: [] });
  });

  it('GET /api/audit: entrega la trazabilidad del paciente en orden de registro', async () => {
    const response = await http().get('/api/audit').query({ patient_id: PATIENT }).expect(200);

    const kinds = (response.body.entries as { kind: string }[]).map((e) => e.kind);
    expect(kinds).toEqual(
      expect.arrayContaining([
        'STATE_CHANGED',
        'CATEGORY_ESCALATED',
        'BED_ASSIGNMENT_ATTEMPTED',
        'BED_ASSIGNMENT_SUCCEEDED',
      ]),
    );
    expect(kinds.filter((k) => k === 'BED_ASSIGNMENT_SUCCEEDED')).toHaveLength(1);
    const sequences = (response.body.entries as { sequence: number }[]).map((e) => e.sequence);
    expect(sequences).toEqual([...sequences].sort((a, b) => a - b));
  });

  it('GET /api/audit: filtra por tipo y rechaza tipos desconocidos', async () => {
    const rejected = await http().get('/api/audit').query({ kind: 'EVENT_REJECTED' }).expect(200);
    expect(rejected.body.total).toBeGreaterThanOrEqual(2);

    await http().get('/api/audit').query({ kind: 'NO_EXISTE' }).expect(400);
  });

  it('GET /api/health: sigue reportando la base de datos disponible', async () => {
    const response = await http().get('/api/health').expect(200);
    expect(response.body).toMatchObject({ status: 'ok', database: 'up' });
  });
}

describeWithDatabase(SUITE, suite);
