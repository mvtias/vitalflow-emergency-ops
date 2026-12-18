import type { PatientEpisode } from '../../domain/patient/patient-episode';

/**
 * Lectura de los episodios que esperan atención (`WAITING_CARE`) para proyectar la cola (VF-006).
 * Es una consulta del **estado actual**: no reconstruye cortes históricos. Para evaluar un corte
 * pasado se procesan los eventos hasta ese corte con el motor existente.
 * Cada llamada devuelve instancias nuevas; el consumidor no debe modificarlas.
 */
export interface WaitingEpisodesReader {
  findWaiting(): Promise<readonly PatientEpisode[]>;
}
