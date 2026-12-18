import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { HealthStatus } from '@vitalflow/shared';
import type { AppConfig } from '../../../../config/configuration';
import { PrismaService } from '../../../../infrastructure/persistence/prisma.service';
import { HealthResponseDto } from './health-response.dto';

@Injectable()
export class HealthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService<AppConfig, true>,
  ) {}

  async check(): Promise<HealthResponseDto> {
    const service = this.configService.get('serviceName', { infer: true });
    let database: 'up' | 'down' = 'down';

    try {
      await this.prisma.$queryRaw`SELECT 1`;
      database = 'up';
    } catch {
      database = 'down';
    }

    const base: HealthStatus = {
      status: database === 'up' ? 'ok' : 'degraded',
      service,
      timestamp: new Date().toISOString(),
    };

    return {
      ...base,
      database,
    };
  }
}
