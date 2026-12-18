import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Logger as PinoLogger } from 'nestjs-pino';
import { AppModule } from './app.module';
import type { AppConfig } from './config/configuration';
import { PrismaService } from './infrastructure/persistence/prisma.service';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, {
    bufferLogs: true,
  });

  const logger = app.get(PinoLogger);
  app.useLogger(logger);

  const configService = app.get(ConfigService<AppConfig, true>);
  const port = configService.get('port', { infer: true });
  const apiPrefix = configService.get('apiPrefix', { infer: true });
  const serviceName = configService.get('serviceName', { infer: true });

  app.setGlobalPrefix(apiPrefix);
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  const swaggerConfig = new DocumentBuilder()
    .setTitle('VitalFlow — Emergency Operations Engine API')
    .setDescription(
      [
        'Motor de operaciones de urgencia orientado a eventos (arquitectura hexagonal sobre NestJS + PostgreSQL/Prisma).',
        '',
        '**Superficie HTTP de `apps/api`:**',
        '- `POST /api/events`: procesa un evento de urgencia (idempotente, auditado).',
        '- `GET /api/queue?at=`: cola de espera priorizada y brechas de SLA.',
        '- `POST /api/escalations/evaluate`: escalamiento automático por espera (R4).',
        '- `POST /api/beds/assign`: asignación de box con reintentos y `PENDING_BOX` (R5/R6).',
        '- `GET /api/alerts/saturation`: alertas de saturación (R7).',
        '- `GET /api/audit`: bitácora de decisiones con filtros.',
        '- `GET /api/health`: salud del servicio y conectividad PostgreSQL.',
        '',
        'El simulador HTTP de camas (`apps/beds-simulator`, puerto `3001`) expone `POST /asignar`, `GET /estado` y `GET /health`.',
        'La demostración determinista de 14 pasos se ejecuta con `npm run demo`; el replay y el benchmark con `npm run benchmark:replay`.',
      ].join('\n'),
    )
    .setVersion('1.0.0')
    .addTag('events', 'Ingesta de eventos de urgencia (idempotencia y rechazos auditados)')
    .addTag('queue', 'Cola de espera priorizada y brechas de SLA')
    .addTag('escalations', 'Escalamiento automático por tiempo de espera')
    .addTag('beds', 'Asignación de box con el sistema de camas simulado')
    .addTag('alerts', 'Alertas de saturación')
    .addTag('audit', 'Bitácora de decisiones')
    .addTag('health', 'Salud del servicio y verificación de conectividad a PostgreSQL')
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('docs', app, document);

  const prismaService = app.get(PrismaService);
  await prismaService.enableShutdownHooks(app);

  app.enableShutdownHooks();

  await app.listen(port);

  const nestLogger = new Logger('Bootstrap');
  nestLogger.log(`${serviceName} escuchando en el puerto ${port}`);
  nestLogger.log(`Swagger UI disponible en http://localhost:${port}/docs`);
  nestLogger.log(`Health check en http://localhost:${port}/${apiPrefix}/health`);
}

void bootstrap();
