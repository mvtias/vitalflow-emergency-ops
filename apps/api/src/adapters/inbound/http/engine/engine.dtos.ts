import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  AUDIT_ENTRY_KINDS,
  type AuditEntryKind,
} from '../../../../application/ports/audit-log.port';

/** Hora clínica del servicio: `YYYY-MM-DDTHH:mm`, sin zona horaria (ADR-005). */
export const CLINICAL_INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const INSTANT_MESSAGE = 'Se espera una hora clínica con formato YYYY-MM-DDTHH:mm.';

/** Cuerpo de `POST /api/escalations/evaluate`. Sin `at` se usa el reloj del servicio. */
export class EvaluateEscalationsDto {
  @ApiPropertyOptional({
    example: '2030-05-10T12:10',
    description: 'Hora clínica de evaluación. Omitida: hora del servidor.',
  })
  @IsOptional()
  @Matches(CLINICAL_INSTANT_PATTERN, { message: INSTANT_MESSAGE })
  at?: string;
}

/** Query de `GET /api/queue`. */
export class QueueQueryDto {
  @ApiPropertyOptional({
    example: '2030-05-10T11:20',
    description: 'Hora clínica de la cola. Omitida: hora del servidor.',
  })
  @IsOptional()
  @Matches(CLINICAL_INSTANT_PATTERN, { message: INSTANT_MESSAGE })
  at?: string;
}

/** Cuerpo de `POST /api/beds/assign`. Mismo nombre de campo que el contrato del simulador. */
export class AssignBedDto {
  @ApiProperty({ example: 'PAC-DEMO-03', maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  paciente_id!: string;
}

/** Cuerpo opcional de `POST /api/beds/reconcile`. */
export class ReconcileBedsDto {
  @ApiPropertyOptional({
    default: true,
    description:
      'Si es `true` (por defecto), reintenta `POST /asignar` para los pendientes que aún no aparecen en `GET /estado`.',
  })
  @IsOptional()
  @IsBoolean()
  retryUnresolved?: boolean;
}

/** Query de `GET /api/audit`: filtros opcionales combinados con «y». */
export class AuditQueryDto {
  @ApiPropertyOptional({ example: 'PAC-DEMO-01' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  patient_id?: string;

  @ApiPropertyOptional({ example: 'EV-DEMO-002' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  event_id?: string;

  @ApiPropertyOptional({ enum: AUDIT_ENTRY_KINDS })
  @IsOptional()
  @IsIn(AUDIT_ENTRY_KINDS)
  kind?: AuditEntryKind;

  @ApiPropertyOptional({ default: 100, minimum: 1, maximum: 500 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}
