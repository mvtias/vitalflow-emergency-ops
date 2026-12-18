import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Post, Res } from '@nestjs/common';
import {
  ApiBody,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { EMERGENCY_ENGINE, EmergencyEngine } from '../../../../application/engine/emergency-engine';
import { AssignBedDto, ReconcileBedsDto } from './engine.dtos';
import {
  presentBedAssignment,
  presentBedReconciliation,
  presentPendingBedAssignments,
} from './engine.presenters';

@ApiTags('beds')
@Controller('beds')
export class BedsController {
  constructor(@Inject(EMERGENCY_ENGINE) private readonly engine: EmergencyEngine) {}

  @Post('assign')
  @ApiOperation({
    summary: 'Solicitar box al sistema de camas (R5/R6)',
    description:
      'Llama a `POST /asignar` del simulador con la clave determinista `asignacion-<paciente_id>`: hasta 3 intentos con timeout de 3 s, misma clave en cada intento y registro persistente con auditoría. Devuelve `ASSIGNED` (200) o `PENDING_BOX` (202) si se agotan los intentos; en ese caso el paciente sigue en la cola. Repetir la solicitud nunca crea un segundo box.',
  })
  @ApiBody({ type: AssignBedDto })
  @ApiOkResponse({ description: 'Box asignado (`status: ASSIGNED`).' })
  @ApiResponse({ status: 202, description: 'Pendiente de box (`status: PENDING_BOX`).' })
  @ApiUnprocessableEntityResponse({ description: 'Identificador de paciente inválido.' })
  async assign(@Body() body: AssignBedDto, @Res({ passthrough: true }) response: Response) {
    const result = await this.engine.assignBed(body.paciente_id);
    response.status(result.kind === 'ASSIGNED' ? 200 : 202);
    return { paciente_id: body.paciente_id, ...presentBedAssignment(result) };
  }

  @Get('pending')
  @ApiOperation({
    summary: 'Listar pacientes pendientes de box (`PENDING_BOX`)',
    description:
      'Entrega la vista operativa de pacientes cuya asignación de box falló tras agotar reintentos y siguen esperando recuperación. El episodio clínico y su lugar en la cola no se alteran.',
  })
  @ApiOkResponse({ description: 'Listado de asignaciones pendientes de box.' })
  async pending() {
    return presentPendingBedAssignments(await this.engine.listPendingBedAssignments());
  }

  @Post('reconcile')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Reconciliar y reintentar pacientes pendientes de box',
    description:
      'Consulta `GET /estado` del sistema de camas para confirmar asignaciones ya realizadas (p. ej. tras un timeout) y, si `retryUnresolved` es `true` (por defecto), reintenta `POST /asignar` con la misma clave idempotente para los pendientes restantes.',
  })
  @ApiBody({ type: ReconcileBedsDto, required: false })
  @ApiOkResponse({ description: 'Resumen de reconciliación y reintentos.' })
  async reconcile(@Body() body?: ReconcileBedsDto) {
    const summary = await this.engine.reconcilePendingBeds(body?.retryUnresolved ?? true);
    return presentBedReconciliation(summary);
  }
}
