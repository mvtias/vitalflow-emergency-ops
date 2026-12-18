import { Body, Controller, HttpCode, HttpStatus, Inject, Post } from '@nestjs/common';
import {
  ApiBody,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { EMERGENCY_ENGINE, EmergencyEngine } from '../../../../application/engine/emergency-engine';
import { EvaluateEscalationsDto } from './engine.dtos';
import { presentEscalations } from './engine.presenters';

@ApiTags('escalations')
@Controller('escalations')
export class EscalationsController {
  constructor(@Inject(EMERGENCY_ENGINE) private readonly engine: EmergencyEngine) {}

  @Post('evaluate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Evaluar escalamientos por tiempo de espera (R4)',
    description:
      'Sube un nivel (C3–C5) a los pacientes con espera estrictamente mayor al doble del objetivo, una sola vez por episodio, registrando el motivo y la auditoría `CATEGORY_ESCALATED`. Es idempotente: una segunda evaluación en el mismo instante no escala nada.',
  })
  @ApiBody({ type: EvaluateEscalationsDto, required: false })
  @ApiOkResponse({ description: 'Escalamientos aplicados en esta evaluación.' })
  @ApiUnprocessableEntityResponse({ description: 'Instante inválido.' })
  async evaluate(@Body() body: EvaluateEscalationsDto) {
    return presentEscalations(await this.engine.evaluateEscalations(body?.at ?? null));
  }
}
