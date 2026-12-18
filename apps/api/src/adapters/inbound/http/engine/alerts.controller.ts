import { Controller, Get, Inject } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { EMERGENCY_ENGINE, EmergencyEngine } from '../../../../application/engine/emergency-engine';
import { presentAlerts } from './engine.presenters';

@ApiTags('alerts')
@Controller('alerts')
export class AlertsController {
  constructor(@Inject(EMERGENCY_ENGINE) private readonly engine: EmergencyEngine) {}

  @Get('saturation')
  @ApiOperation({
    summary: 'Alertas de saturación emitidas (R7)',
    description:
      'Alertas en orden cronológico. Se emite cuando hay al menos 5 pacientes en categoría efectiva C3 esperando, como máximo una por hora (ventana móvil de 60 min).',
  })
  @ApiOkResponse({ description: 'Alertas de saturación registradas.' })
  async saturation() {
    return presentAlerts(await this.engine.saturationAlerts());
  }
}
