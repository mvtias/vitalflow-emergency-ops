import { Body, Controller, Inject, Post, Res } from '@nestjs/common';
import {
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
  type SchemaObject,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { EMERGENCY_ENGINE, EmergencyEngine } from '../../../../application/engine/emergency-engine';
import type {
  EventOutcome,
  EventProcessingResult,
} from '../../../../application/events/event-processing-result';

/** Código HTTP por resultado: la semántica la fija el motor, no el cliente. */
const EVENT_HTTP_STATUS: Readonly<Record<EventOutcome, number>> = {
  ACCEPTED: 201,
  DUPLICATE: 200,
  CONFLICT: 409,
  REJECTED_STRUCTURAL: 422,
  REJECTED_STATE: 422,
};

const EVENT_BODY_SCHEMA: SchemaObject = {
  type: 'object',
  required: ['event_id', 'paciente_id', 'tipo', 'fecha_hora'],
  properties: {
    event_id: { type: 'string', example: 'EV-DEMO-001' },
    paciente_id: { type: 'string', example: 'PAC-DEMO-01' },
    tipo: {
      type: 'string',
      enum: ['llegada', 'triage', 'inicio_atencion', 'alta', 'hospitalizacion'],
    },
    categoria: {
      type: 'integer',
      minimum: 1,
      maximum: 5,
      description: 'Obligatoria solo en `triage`.',
    },
    box: {
      type: 'string',
      example: 'BOX-1',
      description: 'Obligatorio solo en `inicio_atencion`.',
    },
    fecha_hora: { type: 'string', example: '2030-05-10T08:00', description: 'YYYY-MM-DDTHH:mm' },
  },
  example: {
    event_id: 'EV-DEMO-002',
    paciente_id: 'PAC-DEMO-01',
    tipo: 'triage',
    categoria: 4,
    fecha_hora: '2030-05-10T08:05',
  },
};

@ApiTags('events')
@Controller('events')
export class EventsController {
  constructor(@Inject(EMERGENCY_ENGINE) private readonly engine: EmergencyEngine) {}

  @Post()
  @ApiOperation({
    summary:
      'Procesar un evento de urgencia (llegada, triage, inicio de atención, alta, hospitalización)',
    description:
      'Aplica el evento con idempotencia por `event_id`, reglas de dominio del ciclo de vida y reglas operacionales (escalamiento y saturación) en la hora del evento. Todo rechazo queda auditado. Los resultados: `ACCEPTED` (201), `DUPLICATE` (200, sin efectos), `CONFLICT` (409, mismo `event_id` con contenido distinto), `REJECTED_STRUCTURAL` y `REJECTED_STATE` (422).',
  })
  @ApiBody({ schema: EVENT_BODY_SCHEMA })
  @ApiCreatedResponse({ description: 'Evento aceptado (`outcome: ACCEPTED`).' })
  @ApiOkResponse({ description: 'Evento repetido con idéntico contenido (`outcome: DUPLICATE`).' })
  @ApiConflictResponse({
    description: 'Evento repetido con contenido distinto (`outcome: CONFLICT`).',
  })
  @ApiResponse({
    status: 422,
    description:
      'Evento rechazado: no cumple el contrato (`REJECTED_STRUCTURAL`) o el ciclo de vida (`REJECTED_STATE`).',
  })
  async ingest(
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<EventProcessingResult> {
    const result = await this.engine.ingestEvent(body);
    response.status(EVENT_HTTP_STATUS[result.outcome]);
    return result;
  }
}
