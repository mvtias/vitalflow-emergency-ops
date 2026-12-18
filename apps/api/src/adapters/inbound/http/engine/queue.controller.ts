import { Controller, Get, Inject, Query } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { EMERGENCY_ENGINE, EmergencyEngine } from '../../../../application/engine/emergency-engine';
import { QueueQueryDto } from './engine.dtos';
import { presentQueue } from './engine.presenters';

@ApiTags('queue')
@Controller('queue')
export class QueueController {
  constructor(@Inject(EMERGENCY_ENGINE) private readonly engine: EmergencyEngine) {}

  @Get()
  @ApiOperation({
    summary: 'Cola de espera priorizada y brechas de SLA',
    description:
      'Orden: categoría efectiva ascendente (C1 primero), luego minutos de espera descendentes, hora de llegada y `paciente_id`. Las brechas se miden contra el objetivo de la categoría original. Usar `at` con la hora clínica de los eventos (p. ej. `2030-05-10T11:20` en la demo).',
  })
  @ApiQuery({ name: 'at', required: false, example: '2030-05-10T11:20' })
  @ApiOkResponse({ description: 'Cola evaluada en el instante indicado.' })
  @ApiUnprocessableEntityResponse({
    description: 'Instante inválido o anterior al triage o escalamiento de un paciente en espera.',
  })
  async queue(@Query() query: QueueQueryDto) {
    return presentQueue(await this.engine.queue(query.at ?? null));
  }
}
