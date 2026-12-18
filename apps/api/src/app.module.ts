import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import { GlobalExceptionFilter } from './adapters/inbound/http/filters/global-exception.filter';
import { CorrelationIdMiddleware } from './adapters/inbound/http/middleware/correlation-id.middleware';
import { HealthModule } from './adapters/inbound/http/health/health.module';
import { EngineHttpModule } from './adapters/inbound/http/engine/engine-http.module';
import configuration from './config/configuration';
import { validateEnv } from './config/env.validation';
import { PersistenceModule } from './infrastructure/persistence/persistence.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      // `npm run start:api` ejecuta el proceso con cwd = apps/api; el .env vive en la raíz del monorepo.
      envFilePath: ['.env', '../../.env'],
      load: [configuration],
      validate: validateEnv,
    }),
    LoggerModule.forRoot({
      forRoutes: ['{*path}'],
      pinoHttp: {
        level: process.env.LOG_LEVEL ?? 'info',
        transport:
          process.env.NODE_ENV !== 'production'
            ? {
                target: 'pino-pretty',
                options: { singleLine: true, colorize: true },
              }
            : undefined,
        customProps: (req) => ({
          correlationId: req.headers['x-correlation-id'],
        }),
        redact: ['req.headers.authorization', 'req.headers.cookie'],
      },
    }),
    PersistenceModule,
    HealthModule,
    EngineHttpModule,
  ],
  providers: [
    {
      provide: APP_FILTER,
      useClass: GlobalExceptionFilter,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CorrelationIdMiddleware).forRoutes('{*path}');
  }
}
