import type { AuditEntry, AuditLog } from '../../../application/ports/audit-log.port';
import type { BedAssignmentStore } from '../../../application/ports/bed-assignment.store.port';
import type { PatientEpisodeRepository } from '../../../application/ports/patient-episode.repository.port';
import type {
  ProcessedEventEntry,
  ProcessedEventStore,
} from '../../../application/ports/processed-event-store.port';
import type { SaturationAlertStore } from '../../../application/ports/saturation-alert.store.port';
import type { TransactionalPorts, UnitOfWork } from '../../../application/ports/unit-of-work.port';
import type { WaitingEpisodesReader } from '../../../application/ports/waiting-episodes.reader.port';
import type { SaturationAlert } from '../../../domain/alerts/saturation-policy';
import { BedAssignmentStatus } from '../../../domain/beds/bed-assignment';
import type { RecordedBedAssignment } from '../../../domain/beds/bed-assignment-record';
import { EpisodeStatus } from '../../../domain/patient/episode-status';
import {
  PatientEpisode,
  type PatientEpisodeSnapshot,
} from '../../../domain/patient/patient-episode';
import type { EventId, PatientId } from '../../../domain/value-objects/identifiers';

/**
 * Estado en memoria de los puertos transaccionales.
 *
 * **No es persistencia definitiva** (VF-004/VF-005) ni ofrece garantías de concurrencia entre
 * procesos (esas las da PostgreSQL, VF-011): existe para demostrar y probar el motor de eventos de
 * forma reproducible.
 */
interface InMemoryState {
  readonly processedEvents: Map<EventId, ProcessedEventEntry>;
  readonly episodes: Map<PatientId, PatientEpisodeSnapshot>;
  readonly audit: AuditEntry[];
  readonly saturationAlerts: SaturationAlert[];
  readonly bedAssignments: Map<PatientId, RecordedBedAssignment>;
}

/**
 * Unidad de trabajo en memoria con semántica de confirmación todo-o-nada:
 * cada `run` trabaja sobre una copia del estado y solo la publica si el trabajo termina sin
 * excepción. Las ejecuciones se serializan dentro del proceso.
 */
export class InMemoryUnitOfWork implements UnitOfWork {
  private committed: InMemoryState = {
    processedEvents: new Map(),
    episodes: new Map(),
    audit: [],
    saturationAlerts: [],
    bedAssignments: new Map(),
  };
  private queue: Promise<unknown> = Promise.resolve();

  run<T>(work: (ports: TransactionalPorts) => Promise<T>): Promise<T> {
    const execution = this.queue.then(async () => {
      const draft = copyState(this.committed);
      const result = await work(portsOver(draft));
      this.committed = draft;
      return result;
    });
    this.queue = execution.catch(() => undefined);
    return execution;
  }

  /** Vista de solo lectura del estado confirmado (para pruebas, informes y diagnóstico). */
  get state(): {
    readonly processedEvents: ReadonlyMap<EventId, ProcessedEventEntry>;
    readonly episodes: ReadonlyMap<PatientId, PatientEpisodeSnapshot>;
    readonly audit: readonly AuditEntry[];
    readonly saturationAlerts: readonly SaturationAlert[];
    readonly bedAssignments: ReadonlyMap<PatientId, RecordedBedAssignment>;
  } {
    return this.committed;
  }
}

function copyState(state: InMemoryState): InMemoryState {
  return {
    processedEvents: new Map(state.processedEvents),
    episodes: new Map(state.episodes),
    audit: [...state.audit],
    saturationAlerts: [...state.saturationAlerts],
    bedAssignments: new Map(state.bedAssignments),
  };
}

function portsOver(state: InMemoryState): TransactionalPorts {
  const processedEvents: ProcessedEventStore = {
    findById: async (eventId) => state.processedEvents.get(eventId) ?? null,
    insertIfAbsent: async (entry) => {
      if (state.processedEvents.has(entry.eventId)) {
        return 'ALREADY_EXISTS';
      }
      state.processedEvents.set(entry.eventId, entry);
      return 'INSERTED';
    },
  };
  // Se guardan instantáneas inmutables y se restaura una instancia nueva en cada lectura,
  // igual que lo haría un repositorio sobre base de datos (sin alias entre transacciones).
  const episodes: PatientEpisodeRepository = {
    findByPatientId: async (patientId) => {
      const snapshot = state.episodes.get(patientId);
      return snapshot === undefined ? null : PatientEpisode.restore(snapshot);
    },
    save: async (episode) => {
      state.episodes.set(episode.patientId, episode.toSnapshot());
    },
  };
  const audit: AuditLog = {
    append: async (entry) => {
      state.audit.push(entry);
    },
  };
  const waitingEpisodes: WaitingEpisodesReader = {
    findWaiting: async () =>
      [...state.episodes.values()]
        .filter((snapshot) => snapshot.status === EpisodeStatus.WAITING_CARE)
        .map((snapshot) => PatientEpisode.restore(snapshot)),
  };
  const saturationAlerts: SaturationAlertStore = {
    // Las ejecuciones en memoria ya se serializan dentro del proceso.
    lockEvaluation: () => Promise.resolve(),
    latest: async () => state.saturationAlerts.at(-1) ?? null,
    append: async (alert) => {
      state.saturationAlerts.push(alert);
    },
    list: async () => [...state.saturationAlerts],
  };
  // Registros inmutables: guardar reemplaza la entrada (las ejecuciones ya se serializan).
  const bedAssignments: BedAssignmentStore = {
    findByPatientId: async (patient) => state.bedAssignments.get(patient) ?? null,
    findPending: async () =>
      [...state.bedAssignments.values()]
        .filter((record) => record.status === BedAssignmentStatus.PENDING_BOX)
        .sort((a, b) => a.patientId.localeCompare(b.patientId)),
    save: async (record) => {
      state.bedAssignments.set(record.patientId, record);
    },
  };
  return { processedEvents, episodes, audit, waitingEpisodes, saturationAlerts, bedAssignments };
}
