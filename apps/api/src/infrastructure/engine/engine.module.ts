import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { EMERGENCY_ENGINE, EmergencyEngine } from '../../application/engine/emergency-engine';
import { DEMO_TARGET_TIMES_CONFIG } from '../../application/demo/emergency-operations-demo';
import type { AppConfig } from '../../config/configuration';
import { TargetTimePolicy } from '../../domain/policies/target-time-policy';
import { HttpBedAssignmentGateway } from '../beds/http-bed-assignment.gateway';
import { loadTargetTimePolicy } from '../config/target-times.loader';
import { PrismaAuditTrailReader } from '../persistence/prisma/prisma-audit-trail.reader';
import { PrismaSaturationAlertStore } from '../persistence/prisma/prisma-saturation-alert.store';
import { PrismaUnitOfWork } from '../persistence/prisma/prisma-unit-of-work';
import { PrismaWaitingEpisodesReader } from '../persistence/prisma/prisma-waiting-episodes.reader';
import { PrismaService } from '../persistence/prisma.service';
import { SystemClock } from '../clock/system-clock';
import { BedRecoveryWorker } from './bed-recovery.worker';

/** Rutas candidatas de `tiempos_objetivo.json` (relativas al directorio de ejecución). */
const TARGET_TIMES_CANDIDATES = [
  'data/official/tiempos_objetivo.json',
  '../../data/official/tiempos_objetivo.json',
] as const;

const logger = new Logger('EngineModule');

/**
 * Resuelve los tiempos objetivo: ruta configurada, o `data/official/` si existe (datos locales,
 * gitignored). Sin archivo, usa los valores de ejemplo del desafío que ya usa la demo, dejando
 * constancia en el log para que la fuente siempre sea explícita.
 */
export function resolveTargetTimes(configuredPath: string): TargetTimePolicy {
  if (configuredPath.trim() !== '') {
    return loadTargetTimePolicy(resolve(configuredPath));
  }
  const detected = TARGET_TIMES_CANDIDATES.map((candidate) =>
    resolve(process.cwd(), candidate),
  ).find((candidate) => existsSync(candidate));
  if (detected !== undefined) {
    logger.log(`Tiempos objetivo cargados desde ${detected}`);
    return loadTargetTimePolicy(detected);
  }
  logger.warn(
    'Sin tiempos_objetivo.json (TARGET_TIMES_FILE ni data/official/): se usan los valores de ejemplo del desafío de la demo.',
  );
  return TargetTimePolicy.fromConfig(DEMO_TARGET_TIMES_CONFIG);
}

/** Composición del motor con los adaptadores PostgreSQL y el simulador de camas reales. */
export function createEmergencyEngine(
  prisma: PrismaService,
  config: ConfigService<AppConfig, true>,
): EmergencyEngine {
  const clock = new SystemClock();
  return new EmergencyEngine({
    unitOfWork: new PrismaUnitOfWork(prisma),
    waitingEpisodes: new PrismaWaitingEpisodesReader(prisma),
    auditTrail: new PrismaAuditTrailReader(prisma),
    saturationAlerts: new PrismaSaturationAlertStore(prisma),
    bedGateway: new HttpBedAssignmentGateway({
      baseUrl: config.get('bedsSimulatorUrl', { infer: true }),
    }),
    targets: resolveTargetTimes(config.get('targetTimesFile', { infer: true })),
    clock,
  });
}

/** Proveedor del motor de operaciones para los adaptadores HTTP (composición en el arranque). */
@Module({
  providers: [
    {
      provide: EMERGENCY_ENGINE,
      inject: [PrismaService, ConfigService],
      useFactory: createEmergencyEngine,
    },
    BedRecoveryWorker,
  ],
  exports: [EMERGENCY_ENGINE],
})
export class EngineModule {}
