import type { SaturationAlert } from '../../domain/alerts/saturation-policy';
import type { UnitOfWork } from '../ports/unit-of-work.port';

/** Consulta de las alertas de saturación emitidas (VF-008), en orden cronológico. */
export class ListSaturationAlertsUseCase {
  constructor(private readonly unitOfWork: UnitOfWork) {}

  execute(): Promise<readonly SaturationAlert[]> {
    return this.unitOfWork.run((ports) => ports.saturationAlerts.list());
  }
}

/** Forma externa de `ejemplos_aceptacion.json` (`alertas_saturacion_a_lo_largo_del_dia`): la hora. */
export function toExternalAlertTimestamp(alert: SaturationAlert): string {
  return alert.at.toString();
}
