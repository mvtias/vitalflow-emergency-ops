import { EpisodeStatus, type Prisma } from '@prisma/client';
import type { PatientEpisodeRepository } from '../../../application/ports/patient-episode.repository.port';
import type { PatientEpisode } from '../../../domain/patient/patient-episode';
import type { PatientId } from '../../../domain/value-objects/identifiers';
import { fromEpisodeRow, toEpisodeData } from './patient-episode.mapper';

/**
 * Una escritura no se aplicó porque el episodio cambió (o se cerró) desde que se leyó, o porque otro
 * proceso lo creó primero. Es un error de infraestructura: la unidad de trabajo hace rollback y el
 * evento no queda registrado, por lo que puede reprocesarse. No es un rechazo de negocio.
 */
export class ConcurrentEpisodeModificationError extends Error {
  constructor(patient: string, detail: string) {
    super(`Actualización concurrente incompatible del episodio ${patient}: ${detail}`);
    this.name = 'ConcurrentEpisodeModificationError';
  }
}

const CLOSED_STATUSES = [EpisodeStatus.DISCHARGED, EpisodeStatus.HOSPITALIZED];

/**
 * Adaptador PostgreSQL de `PatientEpisodeRepository` (VF-005).
 *
 * - Mapea con `toSnapshot` / `PatientEpisode.restore`; cada lectura devuelve una instancia nueva.
 * - Concurrencia optimista: recuerda la `version` leída para cada instancia y actualiza con
 *   `WHERE version = leída`. Si otra transacción confirmó antes, no se actualiza ninguna fila y se
 *   lanza `ConcurrentEpisodeModificationError`: no hay pérdidas silenciosas de actualizaciones.
 * - Nunca sobrescribe un episodio cerrado (`DISCHARGED` / `HOSPITALIZED`), aunque el dominio ya lo
 *   impide: la condición se repite en la escritura como defensa.
 * - Un episodio nuevo se inserta con `ON CONFLICT DO NOTHING`; si ya existía, se informa como
 *   modificación concurrente sin abortar la transacción PostgreSQL.
 */
export class PrismaPatientEpisodeRepository implements PatientEpisodeRepository {
  private readonly versions = new WeakMap<PatientEpisode, number>();

  constructor(private readonly db: Prisma.TransactionClient) {}

  async findByPatientId(id: PatientId): Promise<PatientEpisode | null> {
    const row = await this.db.patientEpisode.findUnique({ where: { patientId: id } });
    if (row === null) {
      return null;
    }
    const episode = fromEpisodeRow(row);
    this.versions.set(episode, row.version);
    return episode;
  }

  async save(episode: PatientEpisode): Promise<void> {
    const data = toEpisodeData(episode.toSnapshot());
    const readVersion = this.versions.get(episode);

    if (readVersion === undefined) {
      const { count } = await this.db.patientEpisode.createMany({
        data: [{ ...data, version: 1 }],
        skipDuplicates: true,
      });
      if (count === 0) {
        throw new ConcurrentEpisodeModificationError(data.patientId, 'el episodio ya existe.');
      }
      this.versions.set(episode, 1);
      return;
    }

    const { count } = await this.db.patientEpisode.updateMany({
      where: {
        patientId: data.patientId,
        version: readVersion,
        status: { notIn: CLOSED_STATUSES },
      },
      data: { ...data, version: readVersion + 1 },
    });
    if (count === 0) {
      throw new ConcurrentEpisodeModificationError(
        data.patientId,
        `la versión ${readVersion} ya no está vigente o el episodio está cerrado.`,
      );
    }
    this.versions.set(episode, readVersion + 1);
  }
}
