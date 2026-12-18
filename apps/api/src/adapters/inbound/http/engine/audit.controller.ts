import { Controller, Get, Inject, Query } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { EMERGENCY_ENGINE, EmergencyEngine } from '../../../../application/engine/emergency-engine';
import { AuditQueryDto } from './engine.dtos';
import { presentAudit } from './engine.presenters';

@ApiTags('audit')
@Controller('audit')
export class AuditController {
  constructor(@Inject(EMERGENCY_ENGINE) private readonly engine: EmergencyEngine) {}

  @Get()
  @ApiOperation({
    summary: 'Bitácora de decisiones (trazabilidad auditable)',
    description:
      'Entradas en orden de registro. Filtros opcionales combinados con «y»: `patient_id`, `event_id` y `kind`. Consulta la evidencia registrada al decidir; no recalcula reglas.',
  })
  @ApiOkResponse({ description: 'Entradas de auditoría que cumplen el filtro.' })
  @ApiUnprocessableEntityResponse({ description: 'Identificador con formato inválido.' })
  async trail(@Query() query: AuditQueryDto) {
    const entries = await this.engine.auditTrail({
      patientId: query.patient_id,
      eventId: query.event_id,
      kinds: query.kind === undefined ? undefined : [query.kind],
      limit: query.limit ?? 100,
    });
    return presentAudit(entries);
  }
}
