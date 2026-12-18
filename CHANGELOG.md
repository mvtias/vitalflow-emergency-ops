# Registro de cambios

Los cambios relevantes del proyecto se documentan en este archivo.

## [Sin publicar]

### Agregado

- VF-022: superficie HTTP del motor documentada en Swagger: `POST /api/events`, `GET /api/queue`, `POST /api/escalations/evaluate`, `POST /api/beds/assign`, `GET /api/alerts/saturation` y `GET /api/audit`, con fachada `EmergencyEngine`, errores de dominio como `422` con `code`, pruebas unitarias y de integración HTTP contra PostgreSQL y el simulador de camas

- VF-022: demo determinista sintética de 14 pasos (`npm run demo`, `runEmergencyOperationsDemo` + servidor loopback + pruebas unitarias e integración) usando los casos de uso reales
- VF-022: README principal rediseñado para evaluación técnica (diagramas Mermaid de arquitectura, estados y secuencia de reintentos; tablas de SLA y CA1–CA6; guía de uso sin oficiales ni `.git`)
- VF-022: mejora de documentación Swagger en `GET /api/health` (`1.0.0`, DTO con ejemplos y códigos HTTP), colección Postman v2.1 para endpoints verificados (`docs/postman/`), propuesta de adaptadores HTTP inbound (`docs/api-inbound-proposal.md`) y análisis de despliegue económico (`docs/deployment-guide.md`)

## [1.0.0] — 2026-12-17

### Agregado

- VF-002: contratos de borde oficiales y parsers en `@vitalflow/shared` (eventos, tiempos objetivo, camas, ejemplos de aceptación)
- VF-002: modelo de dominio (`ClinicalTime`, `TriageCategory`, `PatientEpisode`, máquina de estados, `TargetTimePolicy`, errores tipados)
- VF-002: puertos de aplicación y `ManualClock`; ADR-005; `docs/domain-model.md`
- VF-003: motor de procesamiento de eventos (`ProcessEmergencyEventUseCase`, `IngestEventStreamUseCase`), adaptadores en memoria no definitivos, fuente JSONL en streaming y contraste local con el dataset oficial
- VF-003: modo de procesamiento histórico en orden cronológico con evidencia del reordenamiento (`executeChronological`) y manejo de fallas de la propia fuente (`aborted.stage`)
- VF-004: tabla `processed_events` con restricción única en `event_id` (migración incremental), adaptador PostgreSQL `PrismaProcessedEventStore` y pruebas contra PostgreSQL real en esquemas aislados
- VF-005: tablas `patient_episodes` y `audit_entries` (migración incremental), `PrismaPatientEpisodeRepository` con control optimista, `PrismaAuditLog` y `PrismaUnitOfWork`: el motor confirma evento, episodio y auditoría en una sola transacción PostgreSQL
- VF-006: cola de espera como proyección de solo lectura (`buildWaitingQueue`, `GetWaitingQueueUseCase`) con orden Q5, explicación por entrada, SLA contra la categoría original y lectura PostgreSQL de episodios en espera
- VF-007: motor de escalamiento (`EscalationPolicy`, `EvaluateEscalationsUseCase`): C3–C5 con espera > 2× el objetivo original suben un nivel una vez, con evidencia y auditoría `CATEGORY_ESCALATED` en la misma transacción; contraste oficial completo de la cola a las 11:05 y 12:00
- VF-007 (Q26): rechazo de un inicio de atención anterior a un escalamiento registrado (`TEMPORAL_REGRESSION`) y validación temporal de la evidencia al restaurar
- VF-008: alertas de saturación (C3 efectiva en espera ≥ 5, máximo una por ventana móvil de 60 min) evaluadas tras cada evento aceptado junto con los escalamientos vigentes; tabla `saturation_alerts` (migración incremental), auditoría `SATURATION_ALERT` y contraste oficial exacto del día completo
- VF-009: simulador local del sistema de camas (`apps/beds-simulator`: `POST /asignar`, `GET /estado`, latencia `0–6 s`, tasa de fallas `503` de `1/5`, idempotencia por `clave`, control de concurrencia, semilla determinista y modo rápido)
- VF-011: reintentos acotados ante fallas transitorias de concurrencia (`RetryingUnitOfWork`, `isTransientPersistenceFailure`) y orden de bloqueos con reglas operacionales que evita interbloqueos; pruebas de concurrencia sobre PostgreSQL real (actualización perdida, creación concurrente, interbloqueo, re-entrega concurrente del stream oficial)
- VF-013: replay determinista hasta cortes arbitrarios (`ReplayToCutoffUseCase`) con comparación golden por campo (`compareReplay`, `goldenCasesFromAcceptanceExamples`); los tres casos oficiales coinciden en orden de recepción y cronológico
- VF-012: consultas de la bitácora de decisiones (`AuditTrailReader`, `AuditTrailQueries`): explicación por paciente y de escalamientos con la evidencia registrada; índices de auditoría (migración incremental)
- VF-010: conector HTTP resiliente (`HttpBedAssignmentGateway` + `AssignBedUseCase`): timeout 3 s, hasta 2 reintentos, misma `clave`, `PENDING_BOX` al agotar; pruebas contra el simulador local
- VF-016: suite determinista de caos y resiliencia del conector de camas (`tests/beds/beds-chaos-resilience.integration-spec.ts`: semillas reproducibles, 503/latencias/timeouts, coexistencia `PENDING_BOX`/remoto y reconciliación vía `GET /estado`, concurrencia de conectores, respuestas hostiles y reinicio)
- VF-015: aceptación oficial integral (`tests/acceptance/official-acceptance.integration-spec.ts`): CA1–CA6 y EJ1–EJ6 con el motor completo sobre PostgreSQL real, el stream oficial local y el simulador de camas real para CA5/CA6; `parseAcceptanceExamples` estricto ante campos desconocidos (M2)
- VF-014: observabilidad y métricas operacionales estructuradas libres de PII (`OperationalMetricsSink`, `summarizeQueueMetrics`, `InMemoryOperationalMetricsCollector`, `ObservableBedAssignmentGateway`, `StructuredLoggerMetricsSink`, `docs/observability.md`: profundidad de cola, brechas SLA, alertas y tasa 503)
- VF-017: benchmark reproducible de replay de día completo (`replay-benchmark.ts`, `npm run benchmark:replay` en memoria y PostgreSQL aislado, `tests/performance/replay-benchmark.integration-spec.ts` y `docs/performance-baseline.md`)
- VF-018: auditoría de seguridad y calidad de código (`docs/security-quality-audit.md`, guardas automatizadas de ADR-001/higiene en `tests/security/security-quality-audit.integration-spec.ts`, cobertura unitaria 100 % en `HttpBedAssignmentGateway`)
- VF-019: consolidación de documentación (`README.md`, `docs/architecture.md`, `docs/development-plan.md`, `docs/README.md`, filas R5/R6 de trazabilidad) y resumen ejecutivo factual de gobernanza e informe de uso de IA (`docs/ai-usage.md`)
- VF-021: registro persistente de la asignación de box (R6, Q37): tabla `bed_assignments` (migración incremental), auditoría `BED_ASSIGNMENT_ATTEMPTED/SUCCEEDED/PENDING` por ejecución del conector (`BedAssignmentRecorder`) y reconciliación de pendientes con `GET /estado` (`ReconcileBedAssignmentsUseCase`); el paciente pendiente de box sigue en `WAITING_CARE` y en la cola
- VF-020: preparación de release y defensa técnica (`docs/release-runbook.md` con guion de demo en vivo, checklist R1–R7/CA1–CA6 y procedimiento `v1.0.0`; enlaces finales en `README.md` y `docs/README.md`; cierre de observaciones documentales O1/O2 y verificación de higiene de repositorio privado)

## [0.1.1-foundation] — 2026-03-16

### Corregido

- Typecheck de CI: compilar `@vitalflow/shared` antes de tipar los workspaces
- Dependabot: ignorar bumps major automáticos

## [0.1.0-foundation] — 2026-03-16

### Agregado

- Monorepo npm workspaces (`apps/api`, `apps/beds-simulator`, `packages/shared`)
- Fundación NestJS: health, validación de config, Pino, Swagger, Prisma
- Docker Compose (API + PostgreSQL en puerto host 5433)
- GitHub Actions CI, Dependabot, plantillas de issue/PR
- Docs de agentes (`AGENTS.md`, `CLAUDE.md`, handoff)
- Documentación de datos oficiales (sin publicar payloads)

### Notas

- Motor de cola/escalamiento/camas aún no implementado
- Archivos oficiales del desafío solo en local bajo `data/official/`
