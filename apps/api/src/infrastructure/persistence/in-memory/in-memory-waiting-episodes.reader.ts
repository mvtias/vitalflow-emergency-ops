import type { WaitingEpisodesReader } from '../../../application/ports/waiting-episodes.reader.port';
import { EpisodeStatus } from '../../../domain/patient/episode-status';
import { PatientEpisode } from '../../../domain/patient/patient-episode';
import type { InMemoryUnitOfWork } from './in-memory-unit-of-work';

/** Lectura en memoria de episodios en espera, sobre el estado confirmado de `InMemoryUnitOfWork`. */
export class InMemoryWaitingEpisodesReader implements WaitingEpisodesReader {
  constructor(private readonly uow: InMemoryUnitOfWork) {}

  findWaiting(): Promise<readonly PatientEpisode[]> {
    return Promise.resolve(
      [...this.uow.state.episodes.values()]
        .filter((snapshot) => snapshot.status === EpisodeStatus.WAITING_CARE)
        .map((snapshot) => PatientEpisode.restore(snapshot)),
    );
  }
}
