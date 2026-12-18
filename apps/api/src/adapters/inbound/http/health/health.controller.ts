import { Controller, Get } from '@nestjs/common';
import {
  ApiInternalServerErrorResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { HealthResponseDto } from './health-response.dto';
import { HealthService } from './health.service';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Get()
  @ApiOperation({
    summary: 'Verificación de salud del servicio y base de datos',
    description:
      'Ejecuta una comprobación ligera (`SELECT 1`) contra PostgreSQL. Devuelve `status: "ok"` cuando la base responde y `status: "degraded"` con `database: "down"` si la base no está disponible.',
  })
  @ApiOkResponse({
    description: 'Estado actual de la API y conectividad con PostgreSQL.',
    type: HealthResponseDto,
  })
  @ApiInternalServerErrorResponse({
    description: 'Error interno no esperado (respuesta genérica sin stack trace).',
  })
  async getHealth(): Promise<HealthResponseDto> {
    return this.healthService.check();
  }
}
