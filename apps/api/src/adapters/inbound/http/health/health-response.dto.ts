import { ApiProperty } from '@nestjs/swagger';

export class HealthResponseDto {
  @ApiProperty({
    enum: ['ok', 'degraded', 'error'],
    example: 'ok',
    description: 'Estado general del servicio (`ok` si PostgreSQL responde; `degraded` si no).',
  })
  status!: 'ok' | 'degraded' | 'error';

  @ApiProperty({
    example: 'vitalflow-api',
    description: 'Nombre del servicio configurado en `SERVICE_NAME`.',
  })
  service!: string;

  @ApiProperty({
    example: '2026-12-17T12:00:00.000Z',
    description: 'Marca temporal ISO-8601 UTC de la comprobación.',
  })
  timestamp!: string;

  @ApiProperty({
    required: false,
    enum: ['up', 'down'],
    example: 'up',
    description: 'Estado de conectividad con PostgreSQL.',
  })
  database?: 'up' | 'down';
}
