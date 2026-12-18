import { Module } from '@nestjs/common';
import { EngineModule } from '../../../../infrastructure/engine/engine.module';
import { AlertsController } from './alerts.controller';
import { AuditController } from './audit.controller';
import { BedsController } from './beds.controller';
import { EscalationsController } from './escalations.controller';
import { EventsController } from './events.controller';
import { QueueController } from './queue.controller';

/** Superficie HTTP del motor de operaciones (controladores delgados sobre `EmergencyEngine`). */
@Module({
  imports: [EngineModule],
  controllers: [
    EventsController,
    QueueController,
    EscalationsController,
    BedsController,
    AlertsController,
    AuditController,
  ],
})
export class EngineHttpModule {}
