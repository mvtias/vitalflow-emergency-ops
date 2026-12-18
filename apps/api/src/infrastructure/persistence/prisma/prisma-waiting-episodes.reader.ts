import { EpisodeStatus, type Prisma } from '@prisma/client';
import type { WaitingEpisodesReader } from '../../../application/ports/waiting-episodes.reader.port';
import type { PatientEpisode } from '../../../domain/patient/patient-episode';
import { fromEpisodeRow } from './patient-episode.mapper';

/**
 * Adaptador PostgreSQL de `WaitingEpisodesReader` (VF-006). Filtra `WAITING_CARE` en la base y
 * reconstruye cada episodio con el mapeador de VF-005 (que valida las invariantes del dominio).
 * Solo lectura: no bloquea filas ni escribe.
 */
export class PrismaWaitingEpisodesReader implements WaitingEpisodesReader {
  constructor(private readonly db: Prisma.TransactionClient) {}

  async findWaiting(): Promise<readonly PatientEpisode[]> {
    const rows = await this.db.patientEpisode.findMany({
      where: { status: EpisodeStatus.WAITING_CARE },
      orderBy: { patientId: 'asc' },
    });
    return rows.map(fromEpisodeRow);
  }
}
