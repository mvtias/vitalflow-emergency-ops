# Arquitectura

## Resumen

VitalFlow es un **monolito modular** con **límites hexagonales** y procesamiento **orientado a eventos**, sobre NestJS, TypeScript strict y PostgreSQL vía Prisma.

**Estado actual:** los contratos de borde (`packages/shared/src/contracts`), el modelo de dominio (`apps/api/src/domain`), los casos de uso de ingestión, cola, escalamiento, alertas, replay, auditoría, observabilidad, demo e integración con camas (`apps/api/src/application`), la persistencia transaccional Prisma (`apps/api/src/infrastructure/persistence/prisma`), el conector HTTP resiliente (`apps/api/src/infrastructure/beds`) y el simulador local de camas (`apps/beds-simulator`) están implementados y validados contra los archivos oficiales locales (`VF-001` a `VF-021`, liberados en `v1.0.0`, más la preparación de entrega `VF-022`). Detalle del modelo en [domain-model.md](./domain-model.md) y [ADR-005](./decisions/ADR-005-domain-model-and-time.md).

## Componentes en runtime

| Componente            | Rol                                                                                                                                                   |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api`            | Aplicación NestJS principal: dominio puro, casos de uso, adaptadores Prisma/HTTP, config y logging                                                    |
| `apps/beds-simulator` | Simulador HTTP local de camas (`POST /asignar`, `GET /estado`, `GET /health`, fallas `503` y latencia)                                                |
| PostgreSQL            | Sistema de registro durable (`processed_events`, `patient_episodes`, `audit_entries`, `saturation_alerts`, `bed_assignments`, `system_health_checks`) |
| `packages/shared`     | Contratos de borde oficiales y parsers estrictos sin dependencias de framework                                                                        |

## Capas lógicas (API)

```mermaid
flowchart TB
  subgraph adapters_in [Adaptadores de entrada]
    HTTP[Controladores HTTP / Swagger]
  end

  subgraph application [Aplicación]
    UC[Casos de uso / puertos]
  end

  subgraph domain [Dominio]
    Model[Entidades / políticas]
  end

  subgraph adapters_out [Adaptadores de salida]
    Prisma[Persistencia Prisma]
    Beds[Cliente simulador de camas]
    Events[Publicadores de eventos - futuro]
  end

  HTTP --> UC
  UC --> Model
  UC --> Prisma
  UC --> Beds
  UC --> Events
```

## Dirección de dependencias permitida

```mermaid
flowchart LR
  Adapters --> Application --> Domain
  Infrastructure --> Application
  Domain -.->|sin imports de framework| Domain
```

- Los controladores solo llaman servicios de aplicación
- El dominio permanece agnóstico al framework
- Prisma pertenece a infraestructura / adaptadores de salida
- Los decoradores NestJS se quedan en los bordes

## Preocupaciones transversales (fundación)

- **Config:** variables de entorno validadas (`apps/api/src/config`)
- **Logging:** Pino vía `nestjs-pino`, middleware de correlación (`x-correlation-id`)
- **Errores:** filtro global de excepciones HTTP
- **Validación:** `ValidationPipe` + decoradores DTO
- **Apagado:** hooks de Nest + desconexión Prisma
- **Docs API:** Swagger UI en `/docs`

## Persistencia

- Schema Prisma en la raíz: `prisma/schema.prisma`, con migraciones incrementales versionadas (`prisma/migrations/`).
- Tablas productivas: `system_health_checks` (fundación), `processed_events` (VF-004), `patient_episodes` y `audit_entries` (VF-005 + índices VF-012), `saturation_alerts` (VF-008) y `bed_assignments` (VF-021). Ver [ADR-003](./decisions/ADR-003-persistence-consistency.md).

## Topología local

```mermaid
flowchart LR
  Client[Cliente HTTP] --> API[vitalflow-api :3000]
  API --> PG[(PostgreSQL host:5433 / contenedor:5432)]
  API -.-> Beds[beds-simulator :3001]
```

Docker Compose ejecuta **API + PostgreSQL**. El simulador de camas puede levantarse con `npm run start:beds-simulator`.

## Flujo de procesamiento de eventos (VF-003)

```mermaid
sequenceDiagram
  participant In as Adaptador de entrada
  participant UC as Caso de uso
  participant P as Contratos (@vitalflow/shared)
  participant TX as UnitOfWork
  participant D as PatientEpisode
  In->>UC: línea JSONL
  UC->>P: parseEmergencyEventLine
  alt error estructural
    UC-->>In: rechazo estructural
  else válido
    UC->>TX: run()
    TX->>TX: insertIfAbsent(event_id, huella)
    alt ya existe y misma huella
      TX-->>UC: DUPLICATE (sin efectos)
    else ya existe y otra huella
      TX-->>UC: CONFLICT (rechazo)
    else nuevo
      TX->>D: start / apply
      D-->>TX: StateTransition o error de estado
      TX->>TX: guardar episodio + auditoría
    end
  end
```

**Estado (VF-003; persistencia en VF-005):** implementado en `ProcessEmergencyEventUseCase`, `IngestEventStreamUseCase` y `planChronologicalOrder` (`apps/api/src/application/events/`). Los puertos están implementados **solo en memoria** (`InMemoryUnitOfWork`, confirmación todo-o-nada dentro del proceso): no es persistencia definitiva (VF-004/005) ni garantía de concurrencia entre procesos (VF-011). No hay endpoint HTTP de ingestión todavía.

Reglas del motor:

- Dos modos sobre el mismo motor (Q15): **ingestión secuencial** (`execute`) en orden de recepción, sin reordenar, conservando las validaciones temporales del dominio; y **procesamiento histórico de archivo finito** (`executeChronological`) en orden de `fecha_hora`, con desempate estable por posición original y evidencia del reordenamiento en `ordering`. El plan solo ordena: la validación, la idempotencia y la aplicación son las mismas en ambos modos.
- Los rechazos de negocio no detienen el procesamiento; una falla de infraestructura o de la propia fuente sí lo detiene y se informa con su etapa (`SOURCE` o `PROCESSING`) y línea (Q17).
- La decisión de dominio se calcula en memoria y se confirma junto con el registro de idempotencia y la auditoría. Si `insertIfAbsent` informa una carrera, se descarta y se reclasifica.

## Persistencia de la idempotencia (VF-004)

```mermaid
flowchart LR
  UC[ProcessEmergencyEventUseCase] -->|puerto| PES[ProcessedEventStore]
  PES -.->|VF-003| MEM[InMemoryUnitOfWork]
  PES -.->|VF-004| PR[PrismaProcessedEventStore]
  PR --> PG[(PostgreSQL: processed_events)]
```

- `PrismaProcessedEventStore` (`apps/api/src/infrastructure/persistence/prisma/`) recibe un cliente Prisma o el cliente de una transacción interactiva, para que una futura unidad de trabajo lo incluya en su transacción.
- La unicidad la garantiza la clave primaria de `processed_events`. `insertIfAbsent` usa `INSERT ... ON CONFLICT DO NOTHING`: un duplicado no lanza una violación de unicidad y la transacción PostgreSQL sigue utilizable. Ante una carrera, la segunda inserción espera a la primera transacción; si esta confirma devuelve `ALREADY_EXISTS`, si hace rollback inserta.
- Los tipos de Prisma no salen de infraestructura: `processed-event.mapper.ts` traduce filas ↔ `ProcessedEventEntry` y rechaza filas incoherentes.
- **Conectado al motor en VF-005** mediante `PrismaUnitOfWork` (ver abajo).

## Persistencia de episodios y unidad de trabajo (VF-005)

```mermaid
flowchart LR
  UC[ProcessEmergencyEventUseCase] --> UOW[PrismaUnitOfWork]
  UOW -->|mismo cliente tx| PES[PrismaProcessedEventStore]
  UOW -->|mismo cliente tx| REP[PrismaPatientEpisodeRepository]
  UOW -->|mismo cliente tx| AUD[PrismaAuditLog]
  PES --> T1[(processed_events)]
  REP --> T2[(patient_episodes)]
  AUD --> T3[(audit_entries)]
```

- `PrismaUnitOfWork.run` abre una transacción interactiva `READ COMMITTED` y entrega los tres adaptadores construidos sobre el mismo cliente transaccional. Cualquier excepción revierte los tres; no hay confirmaciones parciales.
- `PrismaPatientEpisodeRepository` mapea con `toSnapshot` / `PatientEpisode.restore` (el dominio valida la fila al restaurar; una fila inválida es un error de infraestructura). Control optimista con `version` y sin escrituras sobre episodios cerrados (Q19).
- `PrismaAuditLog` solo inserta entradas del contrato `AuditEntry`; consultas y explotación quedan para VF-012.
- La asignación de box del sistema de camas no se persiste aquí: `care_box` es el box informado por el evento `inicio_atencion` (estado clínico-operacional). El estado de integración con camas es de VF-009/010.
- Reintentos ante fallas transitorias: `RetryingUnitOfWork` (VF-011). El adaptador aún no se registra en Nest porque no existe un punto de entrada de ingestión.

## Cola de espera (VF-006)

```mermaid
flowchart LR
  UC[GetWaitingQueueUseCase] -->|now una vez| CL[Clock]
  UC --> RD[WaitingEpisodesReader]
  RD -.-> PR[PrismaWaitingEpisodesReader]
  RD -.-> MEM[InMemoryWaitingEpisodesReader]
  PR --> PG[(patient_episodes WAITING_CARE)]
  UC --> Q[buildWaitingQueue: función pura del dominio]
  Q --> TP[TargetTimePolicy desde tiempos_objetivo.json]
```

- Proyección de solo lectura del estado actual; no se persiste ni duplica el estado de los pacientes.
- El adaptador PostgreSQL filtra `WAITING_CARE` y reutiliza el mapeador de VF-005; no bloquea filas.
- Cortes históricos: procesar los eventos hasta el corte con el motor y proyectar en ese instante (Q23).
- Sin endpoint HTTP todavía; la exposición de la cola llega con el punto de entrada de la API.

## Escalamiento (VF-007)

```mermaid
flowchart LR
  UC[EvaluateEscalationsUseCase] -->|now una vez| CL[Clock]
  UC --> RD[WaitingEpisodesReader: preselección]
  UC --> POL[EscalationPolicy: función pura del dominio]
  POL --> TP[TargetTimePolicy desde tiempos_objetivo.json]
  UC -->|por candidato| UOW[UnitOfWork]
  UOW --> EP[(patient_episodes: evidencia + versión)]
  UOW --> AU[(audit_entries: CATEGORY_ESCALATED)]
```

- La preselección usa la lectura de pacientes en espera; cada candidato se relee y re-evalúa dentro de su transacción.
- Sin cambios de esquema: la evidencia se guarda en las columnas de escalamiento de VF-005.
- La cola (VF-006) consume la categoría efectiva persistida; evaluar escalamientos y proyectar la cola en el mismo instante es coherente con Q24.
- Sin planificador ni endpoint todavía: quién dispara la evaluación periódica llega con el punto de entrada en vivo. Reintentos: `RetryingUnitOfWork` (VF-011).

## Reglas operacionales por evento (VF-008)

```mermaid
flowchart LR
  EV[ProcessEmergencyEventUseCase] -->|evento aceptado| OR[OperationalRules]
  OR -->|1. bloqueo + última alerta| SA[(saturation_alerts)]
  OR -->|2. en espera| WR[WaitingEpisodesReader transaccional]
  OR -->|3. escalamientos en la hora del evento| EP[(patient_episodes)]
  OR -->|4. evaluateSaturation| AL[alerta + SATURATION_ALERT]
  AL --> AU[(audit_entries)]
```

- Todo ocurre en la unidad de trabajo del evento: evento, escalamientos, alerta y auditoría se confirman o revierten juntos.
- `TransactionalPorts` incorpora `waitingEpisodes` y `saturationAlerts` sobre el mismo cliente transaccional.
- `PrismaSaturationAlertStore.latest()` toma `pg_advisory_xact_lock`: las evaluaciones de saturación concurrentes se serializan y no emiten dos alertas dentro del mismo enfriamiento; `at` único como defensa adicional.
- Sin reloj de pared ni planificador: la regla se evalúa en la hora de cada evento aceptado. Reintentos y orden de bloqueos: VF-011.

## Concurrencia y reintentos (VF-011)

```mermaid
flowchart LR
  UC[Caso de uso] --> RU[RetryingUnitOfWork]
  RU -->|intento n| PU[PrismaUnitOfWork]
  PU -->|falla| CL{isTransientPersistenceFailure}
  CL -->|transitoria| RU
  CL -->|otra| ERR[se propaga: Q17]
```

- `RetryingUnitOfWork` (aplicación) decora cualquier `UnitOfWork`: ante una falla clasificada como transitoria, la transacción ya se revirtió y el trabajo completo se repite en una transacción nueva que relee el estado y vuelve a decidir (Q32). Intentos acotados con espera exponencial corta; al agotarlos, error explícito.
- `isTransientPersistenceFailure` (infraestructura) conoce los errores de Prisma/PostgreSQL: conflicto optimista o creación concurrente del episodio, P2034, SQLSTATE 40001/40P01 (en Prisma 6 un interbloqueo llega como error desconocido con el SQLSTATE en el mensaje, o como P2010 si la víctima es una consulta SQL directa; ambos formatos verificados contra PostgreSQL 16).
- Orden de bloqueos (Q33): con reglas operacionales, el evento toma `pg_advisory_xact_lock` de evaluación antes de la fila del episodio. Sin ese orden, un evento que bloquea la fila R y espera la evaluación y otra transacción que tiene la evaluación y quiere escalar R forman un ciclo (40P01, reproducido en pruebas).
- Aislamiento: se mantiene `READ COMMITTED`; la consistencia se apoya en la versión optimista, la clave primaria de `processed_events`, la unicidad del episodio por paciente y el bloqueo de evaluación.

## Replay determinista (VF-013)

- `ReplayToCutoffUseCase` (aplicación) compone los casos de uso existentes sin reglas nuevas: selección hasta el corte, ingestión con `OperationalRules`, `EvaluateEscalationsUseCase` en el corte, `GetWaitingQueueUseCase` y `ListSaturationAlertsUseCase`. Reloj fijo en el instante de evaluación: mismo stream, corte y modo ⇒ mismo informe.
- Requiere un almacén vacío (el replay reconstruye el estado desde cero); un replay interrumpido no se evalúa ni se proyecta (Q17).
- `compareReplay` y `goldenCasesFromAcceptanceExamples` traducen `ejemplos_aceptacion.json` (leído en tiempo de ejecución) a casos golden y devuelven diferencias por campo; base de VF-015 y VF-017.

## Bitácora de decisiones (VF-012)

- Escritura: `AuditLog.append` en la misma transacción que cada decisión (VF-005/007/008). Lectura: puerto `AuditTrailReader` fuera de las transacciones (`PrismaAuditTrailReader`, `InMemoryAuditTrailReader`), filtros por paciente, evento y tipo, orden de registro; índices `(patient_id, sequence)` y `(kind, sequence)` (migración solo de índices).
- `AuditTrailQueries`: explicación por paciente (línea de tiempo, escalamiento con su evidencia, rechazos, alertas en las que fue contado) y listado de escalamientos. No recalcula reglas (Q36).

## Observabilidad y métricas estructuradas (VF-014)

- Puerto hexagonal `OperationalMetricsSink` (`apps/api/src/application/ports/operational-metrics.port.ts`) con métricas estrictamente libres de PII (`QUEUE_DEPTH`, `SATURATION_ALERT_EMITTED`, `ESCALATIONS_APPLIED`, `EVENT_PROCESSED`, `BED_CONNECTOR_ATTEMPT`, `BED_CONNECTOR_RESULT`).
- `summarizeQueueMetrics` resume profundidad por categoría efectiva y brechas de SLA por categoría original; `ObservableBedAssignmentGateway` decora `BedAssignmentGateway` para medir latencia y tasa de `503`; `InMemoryOperationalMetricsCollector` calcula instantáneas (`rate503`, promedios, contadores); `StructuredLoggerMetricsSink` emite registros JSON compatibles con Pino (`event: 'vitalflow.metric'`).
- Emisión post-commit en `ProcessEmergencyEventUseCase` (sin métricas fantasma ante rollbacks) y aislamiento de fallas vía `emitMetricSafely` / `CompositeMetricsSink`. Catálogo completo en [observability.md](./observability.md).

## Registro de asignación de box (VF-021)

- El conector (`AssignBedUseCase`) hace las llamadas HTTP fuera de toda transacción; con `BedAssignmentRecorder` cada ejecución se registra después, en una sola `UnitOfWork`: auditoría `BED_ASSIGNMENT_ATTEMPTED` por intento, `BED_ASSIGNMENT_SUCCEEDED` o `BED_ASSIGNMENT_PENDING` con el resultado, y el estado por paciente en `bed_assignments` (puerto `BedAssignmentStore`).
- El estado de asignación es ortogonal al episodio clínico: `PENDING_BOX` no cambia `WAITING_CARE` ni el box clínico (que llega con `inicio_atencion`), así que el paciente sigue en la cola.
- Si el registro falla tras una asignación remota, el error se propaga; repetir es seguro (misma clave, mismo box) y `ReconcileBedAssignmentsUseCase` resuelve pendientes con `GET /estado`.

## Orientación a eventos

Cuando existan contratos oficiales de eventos, preferir:

1. DTOs / mappers de entrada en el borde del adaptador
2. Handlers de aplicación que orquestan decisiones de dominio
3. Puertos de salida para persistencia, alertas y asignación de boxes
4. Idempotencia y consistencia transaccional en transiciones de estado

No introducir un message broker salvo que los materiales oficiales lo exijan.
