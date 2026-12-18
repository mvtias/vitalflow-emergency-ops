import type { SaturationAlert } from '../../domain/alerts/saturation-policy';

/**
 * Registro persistente de alertas de saturación (VF-008). Participa de la unidad de trabajo del
 * evento que la dispara: la alerta, su auditoría y los cambios del evento se confirman juntos.
 *
 * `latest()` es la lectura previa a evaluar la regla: la implementación debe serializar las
 * evaluaciones concurrentes de saturación (p. ej. con un bloqueo de transacción) para que dos
 * transacciones no emitan alertas dentro del mismo enfriamiento.
 *
 * `lockEvaluation()` toma ese mismo bloqueo de forma explícita (VF-011, Q33): el motor de eventos lo
 * pide antes de leer y escribir el episodio, para que todas las transacciones con reglas
 * operacionales adquieran los bloqueos en el mismo orden (primero la evaluación, luego las filas).
 * Es reentrante dentro de la transacción y se libera al confirmar o revertir.
 */
export interface SaturationAlertStore {
  lockEvaluation(): Promise<void>;
  latest(): Promise<SaturationAlert | null>;
  append(alert: SaturationAlert): Promise<void>;
  /** Alertas emitidas en orden cronológico. */
  list(): Promise<readonly SaturationAlert[]>;
}
