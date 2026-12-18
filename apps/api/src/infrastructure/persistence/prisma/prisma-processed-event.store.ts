import type { Prisma } from '@prisma/client';
import type {
  ProcessedEventEntry,
  ProcessedEventStore,
} from '../../../application/ports/processed-event-store.port';
import type { EventId } from '../../../domain/value-objects/identifiers';
import { fromProcessedEventRow, toProcessedEventRow } from './processed-event.mapper';

/**
 * Adaptador PostgreSQL de `ProcessedEventStore` (VF-004).
 *
 * - Recibe un cliente Prisma o el cliente de una transacción interactiva, de modo que una unidad de
 *   trabajo puede incluirlo en su transacción.
 * - `insertIfAbsent` usa `createMany({ skipDuplicates: true })`, que Prisma traduce a
 *   `INSERT ... ON CONFLICT DO NOTHING`. Un `event_id` existente no produce una violación de
 *   unicidad, por lo que la transacción PostgreSQL no queda abortada y puede seguir usándose.
 * - La unicidad la garantiza la clave primaria de `processed_events`; no hay comprobación previa.
 *   Ante una carrera, la inserción concurrente espera a la primera transacción y, si esta confirma,
 *   devuelve `ALREADY_EXISTS`.
 * - Nunca actualiza filas: el primer registro prevalece.
 */
export class PrismaProcessedEventStore implements ProcessedEventStore {
  constructor(private readonly db: Prisma.TransactionClient) {}

  async findById(id: EventId): Promise<ProcessedEventEntry | null> {
    const row = await this.db.processedEvent.findUnique({ where: { eventId: id } });
    return row === null ? null : fromProcessedEventRow(row);
  }

  async insertIfAbsent(entry: ProcessedEventEntry): Promise<'INSERTED' | 'ALREADY_EXISTS'> {
    const { count } = await this.db.processedEvent.createMany({
      data: [toProcessedEventRow(entry)],
      skipDuplicates: true,
    });
    return count === 1 ? 'INSERTED' : 'ALREADY_EXISTS';
  }
}
