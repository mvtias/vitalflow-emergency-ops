# VitalFlow — Emergency Operations Engine

![Node.js](https://img.shields.io/badge/Node.js-24%20LTS-339933?style=flat-square)
![TypeScript](https://img.shields.io/badge/TypeScript-5.8%20strict-3178C6?style=flat-square)
![NestJS](https://img.shields.io/badge/NestJS-11-E0234E?style=flat-square)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?style=flat-square)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square)
![Release](https://img.shields.io/badge/release-v1.0.0-0A7E3C?style=flat-square)
![CI](https://img.shields.io/badge/CI-GitHub%20Actions-2088FF?style=flat-square)

## Descripción ejecutiva

**VitalFlow** es un motor backend orientado a eventos para operaciones de urgencia desarrollado para el desafío técnico **AI Build Day UC CHRISTUS (Problema 5: «Urgencia: quién sigue y a quién se le pasó el tiempo»)**. Implementa un monolito modular con **arquitectura hexagonal** en Node.js 24 LTS, TypeScript strict, NestJS y PostgreSQL 16 (Prisma), diseñado para ofrecer priorización explicable, escalamiento determinista, idempotencia transaccional, integración resiliente con un sistema simulado de camas y trazabilidad auditable sin dependencias de IA en runtime.

## Problema que resuelve

En un servicio de urgencia con eventos que pueden llegar repetidos o fuera de secuencia y con dependencias externas inestables (sistema de asignación de boxes):

- Es necesario determinar en todo instante **qué paciente sigue en atención** según su categoría de triage vigente y su tiempo real de espera.
- Se debe detectar **a quién se le excedió el tiempo objetivo** y **escalar automáticamente** su prioridad cuando supera el doble del objetivo, registrando el motivo auditable.
- Los **eventos duplicados** no deben alterar el estado de negocio y los **eventos fuera de orden de ciclo de vida** deben rechazarse de forma informada.
- Las **fallas o latencias del sistema de camas** no deben generar asignaciones duplicadas ni expulsar al paciente de la cola de espera.
- La **saturación del servicio** (≥ 5 pacientes C3 en espera) debe alertarse a lo sumo una vez por hora.

## Capacidades principales

- **Contratos oficiales estrictos (`packages/shared`):** validadores puros sin dependencias externas para eventos JSONL, `tiempos_objetivo.json`, contrato HTTP de camas y ejemplos de aceptación.
- **Motor de eventos idempotente y transaccional (`VF-003`–`VF-005`, `VF-011`):** ingestión en orden de recepción o cronológico histórico (`Q15`), unicidad durable por `event_id` en PostgreSQL (`INSERT ... ON CONFLICT DO NOTHING`), control optimista por versión (`Q19`), reintentos acotados ante fallas transitorias (`RetryingUnitOfWork`, `Q32`) y orden de bloqueos libre de interbloqueos (`Q33`).
- **Cola priorizada y detección de brechas SLA (`VF-006`):** proyección de solo lectura ordenada por categoría efectiva ascendente y espera descendente (`Q5`), midiendo cumplimiento contra el objetivo de la categoría original (`Q22`).
- **Escalamiento automático auditable (`VF-007`):** C3–C5 con espera estrictamente mayor a `2 × objetivo` suben un nivel una sola vez, registrando evidencia y auditoría `CATEGORY_ESCALATED` en la misma transacción.
- **Alertas de saturación (`VF-008`):** disparo por nivel (≥ 5 pacientes con categoría efectiva C3 en `WAITING_CARE`), ventana móvil inclusiva de 60 minutos (`Q3`) y serialización vía `pg_advisory_xact_lock`.
- **Simulador de camas + conector resiliente + registro R6 (`VF-009`, `VF-010`, `VF-016`, `VF-021`):** simulador HTTP local (`POST /asignar`, `GET /estado`, `GET /health`), conector con timeout `3 s`, máx. `2` reintentos, clave idempotente determinista (`asignacion-<paciente_id>`), degradación a `PENDING_BOX` persistida en `bed_assignments`, auditoría `BED_ASSIGNMENT_*` y reconciliación con `GET /estado`.
- **Bitácora explicable, replay determinista, observabilidad y benchmark (`VF-012`–`VF-015`, `VF-017`, `VF-018`):** consultas sin recalcular reglas (`Q36`), replay a cualquier corte (`Q35`), métricas estructuradas sin PII y guardas automatizadas de seguridad/ADR-001 en CI.

## Valor agregado e innovación (más allá del mínimo del desafío)

Además de cumplir con las reglas R1–R7 y los criterios de aceptación CA1–CA6, VitalFlow incorpora capacidades pensadas para operación real y evaluación auditable:

- **Arquitectura hexagonal verificada automáticamente:** dominio y aplicación están 100 % libres de NestJS y Prisma, con una prueba automatizada en CI que impide filtrar dependencias de infraestructura al núcleo.
- **Concurrencia real en PostgreSQL 16:** idempotencia durable (`INSERT ... ON CONFLICT`), control optimista por versión, serialización de alertas con `pg_advisory_xact_lock` y reintentos transaccionales acotados ante fallas transitorias (`40001`/`40P01`).
- **Explicabilidad auditable sin recalcular:** cada posición en la cola, cada escalamiento y cada intento de asignación de box dejan evidencia persistida consultable por paciente (`GET /api/audit?patient_id=...`).
- **Resiliencia probada con caos determinista:** suite de caos sembrado contra el simulador real (`503`, timeouts, respuestas truncadas, concurrencia de 10 clientes en paralelo) y reconciliación de `PENDING_BOX` vía `GET /estado`.
- **Evaluación en 1 comando:** `npm run demo` ejecuta un flujo determinista de 14 pasos sin necesitar los datos oficiales, `docker compose up --build -d` levanta PostgreSQL + simulador + API listos con Swagger UI en `/docs`, y `npm run benchmark:replay` mide latencia y throughput reales.
- **Privacidad por diseño:** métricas operacionales estrictamente libres de PII y cero dependencias de APIs de IA en runtime.

## Quick Start

### Requisitos

- **Node.js 24 LTS** ([`.nvmrc`](./.nvmrc)) y **npm 10+**
- **Docker + Docker Compose** (PostgreSQL 16 en puerto host **`5433`** para evitar conflictos con `5432` local)
- **Git** (opcional; ver nota sobre ejecución desde paquete ZIP sin `.git` en la sección **Estrategia de pruebas**)

### Instalación y prueba rápida (< 5 minutos tras `npm ci`)

```bash
cp .env.example .env
npm ci
npm run prisma:generate
npm run demo
```

Para levantar PostgreSQL 16, aplicar migraciones y correr la API + simulador de camas en local:

```bash
docker compose up -d postgres
npm run prisma:migrate:deploy

# Terminal 1 — API NestJS (http://localhost:3000/api/health y Swagger en /docs)
npm run start:api

# Terminal 2 — Simulador HTTP de camas (http://localhost:3001)
BEDS_SIMULATOR_SEED=42 BEDS_SIMULATOR_FAST_MODE=true npm run start:beds-simulator
```

También se puede levantar **PostgreSQL + simulador de camas + API** juntos mediante Docker Compose:

```bash
docker compose up --build -d
```

## Demo reproducible

El comando **`npm run demo`** ejecuta en pocos segundos una demostración determinista de **14 pasos** utilizando **exclusivamente datos sintéticos propios** (fecha ficticia `2030-05-10`, pacientes `PAC-DEMO-01`..`10`), **sin requerir PostgreSQL ni los archivos oficiales**, invocando los casos de uso reales del motor y servidores HTTP reales en loopback:

```bash
npm run demo
# Salida estructurada en JSON:
npm run demo -- --json
```

Recorrido verificado que ejecuta `npm run demo`:

1. Ingreso de 4 pacientes sintéticos (`llegada`).
2. Clasificación mediante `triage` (C2, C3, C4).
3. Proyección de la cola priorizada inicial (`11:20`).
4. Identificación de SLA excedidos (`PAC-DEMO-02` +15 min, `PAC-DEMO-01` +75 min).
5. Escalamiento automático a las `12:10` (C4 → C3 y C3 → C2) y verificación de idempotencia (reevaluación = 0 escalamientos).
6. Lectura del motivo de escalamiento desde la bitácora (`"escalada de C4 a C3: espera 245 min > 2 x 120 min"`).
7. Reenvío de evento duplicado (`EV-DEMO-002` → `DUPLICATE`, sin efectos de negocio).
8. Rechazo informado de evento inválido (`EV-DEMO-010`, alta antes del triage → `REJECTED_STATE / INVALID_TRANSITION`).
9. Asignación de box exitosa en 1 intento (`PAC-DEMO-03` → `ASSIGNED`).
10. Asignación tras 2 fallas HTTP `503` con misma clave idempotente y un único box en `GET /estado` (`PAC-DEMO-02` → `ASSIGNED` en 3 intentos).
11. Agotamiento de reintentos ante `503` persistente (`PAC-DEMO-01` → `PENDING_BOX` tras 3 intentos).
12. Verificación R6: `PAC-DEMO-01` persiste `PENDING_BOX`, conserva su posición en cola y registra 3 auditorías `BED_ASSIGNMENT_ATTEMPTED` + 1 `BED_ASSIGNMENT_PENDING`.
13. Alerta de saturación al alcanzar 5 pacientes C3 efectivos en espera (`2030-05-10T12:22`) y respeto al enfriamiento de 60 minutos ante un 6.º paciente C3.
14. Resumen de métricas operacionales (libres de PII) y conteo de auditoría por tipo.

### Ejemplos JSON sintéticos de entrada y contratos

```json
{"event_id":"EV-DEMO-001","paciente_id":"PAC-DEMO-01","tipo":"llegada","fecha_hora":"2030-05-10T08:00"}
{"event_id":"EV-DEMO-002","paciente_id":"PAC-DEMO-01","tipo":"triage","categoria":4,"fecha_hora":"2030-05-10T08:05"}
```

Solicitud y respuesta del simulador de camas (`POST /asignar`):

```json
{
  "paciente_id": "PAC-DEMO-01",
  "clave": "asignacion-PAC-DEMO-01"
}
```

```json
{
  "paciente_id": "PAC-DEMO-01",
  "box": "BOX-1"
}
```

## Arquitectura

VitalFlow aplica **arquitectura hexagonal dentro de un monolito modular** ([ADR-001](./docs/decisions/ADR-001-hexagonal-architecture.md)). La dirección de dependencias es estrictamente **`adaptadores / infraestructura → aplicación → dominio`**, verificada automáticamente en CI (`tests/security/security-quality-audit.integration-spec.ts`).

```mermaid
flowchart TB
  subgraph inbound [Adaptadores de entrada]
    HTTP[HTTP NestJS / Swagger<br/>GET /api/health, /docs]
    CLI[CLI Demo y Benchmark<br/>npm run demo / benchmark:replay]
  end

  subgraph application [Capa de aplicación — Casos de uso y puertos]
    ING[ProcessEmergencyEventUseCase<br/>IngestEventStreamUseCase]
    QUE[GetWaitingQueueUseCase<br/>EvaluateEscalationsUseCase]
    OPS[OperationalRules<br/>ReplayToCutoffUseCase]
    BED[AssignBedUseCase<br/>BedAssignmentRecorder<br/>ReconcileBedAssignmentsUseCase]
    AUD[AuditTrailQueries]
  end

  subgraph domain [Dominio puro — Sin NestJS ni Prisma]
    EP[PatientEpisode + Máquina de estados]
    POL[TargetTimePolicy / EscalationPolicy<br/>buildWaitingQueue / evaluateSaturation]
    VO[ClinicalTime / TriageCategory / BedAssignmentRecord]
  end

  subgraph outbound [Adaptadores de salida e infraestructura]
    PRISMA[PrismaUnitOfWork + RetryingUnitOfWork]
    GW[HttpBedAssignmentGateway + ObservableBedAssignmentGateway]
    MET[OperationalMetricsSink / Pino JSON]
  end

  PG[(PostgreSQL 16)]
  SIM[apps/beds-simulator :3001]

  HTTP --> application
  CLI --> application
  ING --> EP
  QUE --> POL
  OPS --> POL
  BED --> VO
  AUD --> PRISMA
  application --> PRISMA --> PG
  BED -. fuera de tx .-> GW --> SIM
  application --> MET
```

Detalle completo de módulos y tablas en [`docs/architecture.md`](./docs/architecture.md).

## Modelo de estados

El estado clínico-operacional (`EpisodeStatus`) y el estado de integración con el sistema de camas (`BedAssignmentStatus`) están **deliberadamente desacoplados** ([ADR-005](./docs/decisions/ADR-005-domain-model-and-time.md), Q37): una falla de camas nunca saca al paciente de `WAITING_CARE` ni altera el box clínico informado por `inicio_atencion`.

```mermaid
stateDiagram-v2
  [*] --> AWAITING_TRIAGE: llegada
  AWAITING_TRIAGE --> WAITING_CARE: triage (categoria 1..5)
  WAITING_CARE --> IN_CARE: inicio_atencion (box)
  IN_CARE --> DISCHARGED: alta
  IN_CARE --> HOSPITALIZED: hospitalizacion
  DISCHARGED --> [*]
  HOSPITALIZED --> [*]

  note right of WAITING_CARE
    Único estado considerado para cola,
    SLA, escalamiento (C3-C5) y saturación (C3 >= 5).
    Las 25 combinaciones restantes estado x evento
    se rechazan sin mutar el episodio.
  end note
```

Estado independiente de asignación de box (persistido en `bed_assignments`, VF-021):

```mermaid
stateDiagram-v2
  [*] --> NOT_REQUESTED
  NOT_REQUESTED --> ASSIGNED: POST /asignar 200 OK
  NOT_REQUESTED --> PENDING_BOX: reintentos agotados (R6)
  PENDING_BOX --> ASSIGNED: reintento exitoso o reconciliación GET /estado
```

## Reglas de negocio

### Categorías y tiempos objetivo (R2)

Medidos desde el evento `triage` hasta `inicio_atencion` (o hasta el instante de evaluación mientras el paciente está en `WAITING_CARE`), cargados desde `tiempos_objetivo.json`:

| Categoría | Objetivo máximo de espera | Elegible para escalamiento (R4) | Umbral estricto de escalamiento (`> 2 × objetivo`) | Categoría tras escalar |
| :-------: | ------------------------: | :-----------------------------: | -------------------------------------------------: | :--------------------: |
|   `C1`    |         0 min (inmediato) |               No                |                                                  — |           —            |
|   `C2`    |                    10 min |               No                |                                                  — |           —            |
|   `C3`    |                    60 min |               Sí                |                                        `> 120 min` |          `C2`          |
|   `C4`    |                   120 min |               Sí                |                                        `> 240 min` |          `C3`          |
|   `C5`    |                   240 min |               Sí                |                                        `> 480 min` |          `C4`          |

### Resumen de reglas R1–R7

- **R1 (Eventos e idempotencia):** ingestión de `llegada`, `triage`, `inicio_atencion`, `alta`, `hospitalizacion`; `event_id` repetido con misma huella ⇒ `DUPLICATE` sin efectos; huella distinta ⇒ `CONFLICT`; transición o regresión temporal inválida ⇒ rechazo informado (`INVALID_TRANSITION` / `TEMPORAL_REGRESSION`) y auditado.
- **R3 (Cola priorizada):** orden `Q5`: categoría efectiva ↑ → espera desde triage ↓ → llegada ↑ → `paciente_id` ↑ (unidades de código). El incumplimiento de SLA se mide contra la categoría **original** (`Q22`).
- **R4 (Escalamiento):** solo `C3`, `C4`, `C5` en `WAITING_CARE`; espera estrictamente mayor a `2 × objetivo`; un único ascenso de un nivel; motivo registrado en episodio y en `audit_entries` (`CATEGORY_ESCALATED`).
- **R5 y R6 (Camas y degradación controlada):** conector con timeout `3 s`, máx. `2` reintentos adicionales (hasta 3 intentos), misma clave determinista `asignacion-<paciente_id>`; al agotar reintentos ⇒ `PENDING_BOX` persistido en `bed_assignments`, auditoría `BED_ASSIGNMENT_ATTEMPTED` / `BED_ASSIGNMENT_PENDING`, paciente conserva `WAITING_CARE` y su lugar en cola.
- **R7 (Saturación):** `≥ 5` pacientes con categoría **efectiva** `C3` en `WAITING_CARE` ⇒ `SATURATION_ALERT`; a lo sumo una alerta por ventana móvil inclusiva de 60 minutos (`Q3`).

## API y Swagger

Superficie HTTP vigente, documentada en OpenAPI 3 (Swagger UI en `http://localhost:3000/docs`):

| Servicio              | Endpoint                         | Descripción                                                                                                                                        |
| --------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api` (`:3000`)  | `GET /api/health`                | Estado de la API y comprobación ligera `SELECT 1` contra PostgreSQL 16                                                                             |
| `apps/api` (`:3000`)  | `POST /api/events`               | Procesa un evento de urgencia (`llegada`, `triage`, `inicio_atencion`, `alta`, `hospitalizacion`) con idempotencia por `event_id`                  |
| `apps/api` (`:3000`)  | `GET /api/queue?at=`             | Cola de espera priorizada evaluada en una hora clínica (`YYYY-MM-DDTHH:mm`)                                                                        |
| `apps/api` (`:3000`)  | `POST /api/escalations/evaluate` | Escala un nivel (C3–C5) a quien supera el doble del tiempo objetivo; idempotente en el mismo instante                                              |
| `apps/api` (`:3000`)  | `POST /api/beds/assign`          | Asigna box vía el simulador (`{ paciente_id }`); `200` asignado, `202` `PENDING_BOX` tras agotar reintentos                                        |
| `apps/api` (`:3000`)  | `GET /api/beds/pending`          | Vista operativa de pacientes actualmente en `PENDING_BOX` esperando recuperación                                                                   |
| `apps/api` (`:3000`)  | `POST /api/beds/reconcile`       | Reconcilia pendientes contra `GET /estado` y reintenta asignación con la misma clave idempotente (además corre un worker en 2do plano con backoff) |
| `apps/api` (`:3000`)  | `GET /api/alerts/saturation`     | Alertas de saturación (≥ 5 pacientes C3 en espera, una por ventana de 60 min)                                                                      |
| `apps/api` (`:3000`)  | `GET /api/audit`                 | Bitácora filtrable por `patient_id`, `event_id`, `kind` y `limit`                                                                                  |
| `apps/beds-simulator` | `POST /asignar`                  | Asignación simulada de box (`{ paciente_id, clave }`) con idempotencia                                                                             |
| `apps/beds-simulator` | `GET /estado`                    | Listado de asignaciones confirmadas (`{ paciente_id, box }[]`)                                                                                     |
| `apps/beds-simulator` | `GET /health`                    | Salud del simulador HTTP de camas (`:3001`)                                                                                                        |

Respuestas de error: `400` si la entrada no cumple el formato HTTP; `422` si el evento o la hora no cumplen las reglas del dominio (incluye `code`, p. ej. `INVALID_TRANSITION` o `INVALID_TIMESTAMP`); `500` para fallas inesperadas.

Ejemplo rápido (con la API y la base levantadas, y el simulador en `:3001`):

```bash
curl -X POST http://localhost:3000/api/events -H "Content-Type: application/json" \
  -d '{"event_id":"EV-1","paciente_id":"PAC-1","tipo":"llegada","fecha_hora":"2030-05-10T08:00"}'
curl -X POST http://localhost:3000/api/events -H "Content-Type: application/json" \
  -d '{"event_id":"EV-2","paciente_id":"PAC-1","tipo":"triage","categoria":4,"fecha_hora":"2030-05-10T08:05"}'
curl "http://localhost:3000/api/queue?at=2030-05-10T08:30"
curl -X POST http://localhost:3000/api/escalations/evaluate -H "Content-Type: application/json" -d '{"at":"2030-05-10T12:10"}'
curl -X POST http://localhost:3000/api/beds/assign -H "Content-Type: application/json" -d '{"paciente_id":"PAC-1"}'
curl "http://localhost:3000/api/audit?patient_id=PAC-1"
```

Limitaciones de la superficie HTTP (declaradas, no ocultas):

- `POST /api/beds/assign` no exige que el paciente esté en `WAITING_CARE`; la validación de estado queda para una iteración posterior.
- `GET /api/queue` sin `at` usa el reloj del servidor. Como el dataset oficial usa `2026-12-16` y la demo sintética usa `2030-05-10`, conviene pasar siempre `at`.
- Si se repite `POST /api/beds/assign` para un paciente ya asignado, el motor devuelve la asignación persistida sin volver a llamar al simulador ni duplicar entradas en la bitácora.
- Las entradas de bitácora de asignación de box usan el reloj del servidor, no la hora clínica.
- Sin autenticación (fuera de alcance del desafío).

Para ejecutar contra los archivos oficiales del desafío en local (sin versionarlos), define `VITALFLOW_OFFICIAL_DATA_DIR` (carpeta con `eventos.jsonl`, `tiempos_objetivo.json`, `ejemplos_aceptacion.json`) y opcionalmente `TARGET_TIMES_FILE` para la API.

- **Colección Postman v2.1:** [`docs/postman/VitalFlow.postman_collection.json`](./docs/postman/VitalFlow.postman_collection.json) con la carpeta _Motor de operaciones_ (ejecutar en orden) y el ambiente [`docs/postman/VitalFlow.local.postman_environment.json`](./docs/postman/VitalFlow.local.postman_environment.json). Requiere el simulador de camas levantado.
- **Decisión de alcance:** la prioridad, la cola y las reglas de escalamiento se evalúan en el motor; el simulador definitivo de camas y las notificaciones siguen fuera de alcance (ver [`docs/api-inbound-proposal.md`](./docs/api-inbound-proposal.md)).

## Sistema de camas simulado

Implementado como workspace independiente en `apps/beds-simulator` cumpliendo `sistema_camas_simulado.md`:

- Latencia simulada entre `0` y `6 000 ms` (dividida por `10` con `BEDS_SIMULATOR_FAST_MODE=true`).
- Tasa de falla HTTP `503` de `1` en `5` (`20 %`).
- Generador pseudoaleatorio reproducible con `BEDS_SIMULATOR_SEED`.
- Idempotencia estricta por `clave` y bloqueo de concurrencia en memoria para impedir doble asignación al mismo paciente (`HTTP 409` ante conflictos de clave/paciente).

```bash
curl -X POST http://localhost:3001/asignar \
  -H "Content-Type: application/json" \
  -d '{"paciente_id":"PAC-DEMO-01","clave":"asignacion-PAC-DEMO-01"}'

curl http://localhost:3001/estado
```

## Resiliencia e idempotencia

```mermaid
sequenceDiagram
  participant UC as AssignBedUseCase
  participant GW as HttpBedAssignmentGateway<br/>(timeout 3 s)
  participant SIM as beds-simulator<br/>(POST /asignar)
  participant REC as BedAssignmentRecorder<br/>(UnitOfWork -> PG)

  Note over UC: clave = "asignacion-" + paciente_id (fuera de transacción DB)
  UC->>GW: Intento 1 (clave, timeout 3000 ms)
  GW->>SIM: POST /asignar { paciente_id, clave }
  SIM-->>GW: 503 Service Unavailable
  GW-->>UC: UNAVAILABLE

  UC->>GW: Intento 2 (misma clave, timeout 3000 ms)
  GW->>SIM: POST /asignar { paciente_id, clave }
  SIM-->>GW: 503 Service Unavailable
  GW-->>UC: UNAVAILABLE

  UC->>GW: Intento 3 (misma clave, timeout 3000 ms)
  GW->>SIM: POST /asignar { paciente_id, clave }
  alt Éxito (CA5)
    SIM-->>GW: 200 OK { paciente_id, box }
    GW-->>UC: ASSIGNED (box)
    UC->>REC: Transacción única: 3x BED_ASSIGNMENT_ATTEMPTED + BED_ASSIGNMENT_SUCCEEDED + bed_assignments=ASSIGNED
  else Falla persistente o timeout (CA6 / R6)
    SIM-->>GW: 503 / AbortError (timeout)
    GW-->>UC: UNAVAILABLE / TIMEOUT
    UC->>REC: Transacción única: 3x BED_ASSIGNMENT_ATTEMPTED + BED_ASSIGNMENT_PENDING + bed_assignments=PENDING_BOX
    Note over UC,REC: Episodio clínico intacto en WAITING_CARE; paciente sigue en cola.<br/>Reconciliación posterior posible vía GET /estado (ReconcileBedAssignmentsUseCase).
  end
```

- **Idempotencia de eventos:** clave primaria sobre `processed_events.event_id` con `INSERT ... ON CONFLICT DO NOTHING`.
- **Concurrencia en base de datos:** control optimista por columna técnica `version` en `patient_episodes` y `bed_assignments`, decorador `RetryingUnitOfWork` (repite el trabajo completo leyendo el estado confirmado ante conflictos optimistas, `P2034` y SQLSTATE `40001`/`40P01`) y bloqueo consultivo `pg_advisory_xact_lock` adquirido antes de las filas del episodio cuando operan reglas (`Q33`), eliminando interbloqueos.

## Criterios de aceptación

Todos los criterios **CA1–CA6** y casos **EJ1–EJ6** están automatizados en `tests/acceptance/official-acceptance.integration-spec.ts` sobre PostgreSQL 16 real (esquema aislado `vf_test_*` por caso) y el simulador real de camas:

| Criterio | Qué valida                                                                   | Suite principal                                                                    |
| :------: | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| **CA1**  | Orden de cola esperado a las `11:05` (categoría efectiva y espera)           | `tests/acceptance/official-acceptance.integration-spec.ts` (`EJ1`)                 |
| **CA2**  | Escalamiento C4 → C3 tras `245 min` (`> 2 × 120 min`) con motivo en bitácora | `tests/acceptance/official-acceptance.integration-spec.ts` (`EJ1`)                 |
| **CA3**  | Evento duplicado sin efectos adicionales (reprocesamiento idempotente)       | `tests/acceptance/official-acceptance.integration-spec.ts` (`EJ2`, `EJ3`)          |
| **CA4**  | Alta anterior al triage rechazada e informada (`INVALID_TRANSITION`)         | `tests/acceptance/official-acceptance.integration-spec.ts` (`EJ4`)                 |
| **CA5**  | Dos fallas (`503`) seguidas de éxito ⇒ un único box en `GET /estado`         | `tests/acceptance/official-acceptance.integration-spec.ts` + `tests/beds/*`        |
| **CA6**  | Sistema de camas sin respuesta ⇒ `PENDING_BOX` persistido y sigue en cola    | `tests/acceptance/official-acceptance.integration-spec.ts` + `tests/persistence/*` |

Cómo ejecutarlos con los archivos oficiales en local:

```bash
docker compose up -d postgres
CI=true VITALFLOW_OFFICIAL_DATA_DIR=./data/official \
  npx jest --config tests/jest.integration.config.ts --runInBand \
  tests/acceptance/official-acceptance.integration-spec.ts
```

## Estrategia de pruebas

```bash
# Reproducción completa del pipeline CI (formato, lint, typecheck, build, cobertura y audit)
npm run ci

# Unitarias de los tres workspaces + integración completa
npm test

# Integración con PostgreSQL obligatorio y datos oficiales locales
CI=true VITALFLOW_OFFICIAL_DATA_DIR=./data/official npm run test:integration
```

### Ejecución sin datos oficiales o desde ZIP sin `.git`

- **Sin archivos oficiales en `data/official/`:** `data/official/` incluye solo `README.md` (los payloads oficiales no se publican sin autorización). Todas las pruebas unitarias, de persistencia PostgreSQL sintética, caos sembrado, observabilidad, benchmark, demo y seguridad se ejecutan normalmente; las suites de contraste/aceptación oficial se omiten limpiamente informando la causa.
- **Desde un paquete ZIP descomprimido sin `.git`:** la cuarta prueba de `tests/security/security-quality-audit.integration-spec.ts` invoca `git ls-files` para verificar archivos rastreados en Git. En una copia sin `.git`, todas las demás pruebas (incluidas las 3 guardas de arquitectura hexagonal ADR-001 y tipado estricto) corren sin Git; para ejecutar también esa cuarta guarda en la carpeta descomprimida basta inicializar un repositorio local temporal (`git init && git add -A`).

Detalle completo de suites en [`docs/testing-strategy.md`](./docs/testing-strategy.md).

## Métricas y observabilidad

VitalFlow expone el puerto hexagonal `OperationalMetricsSink` con emisión estrictamente **libre de PII** (sin `paciente_id`, `event_id`, `box` ni claves de idempotencia):

- `QUEUE_DEPTH`: profundidad total y por categoría efectiva (`C1`–`C5`), cantidad escalada y brechas de SLA por categoría original.
- `EVENT_PROCESSED`, `ESCALATIONS_APPLIED`, `SATURATION_ALERT_EMITTED`: emitidos **post-commit** (sin métricas fantasma ante rollbacks o reintentos).
- `BED_CONNECTOR_ATTEMPT` y `BED_CONNECTOR_RESULT`: duración en ms, tasa de `503` (`rate503`) y resultados `ASSIGNED`/`PENDING_BOX` con conteo de intentos.
- Adaptadores incluidos: `InMemoryOperationalMetricsCollector` y `StructuredLoggerMetricsSink` (salida JSON compatible con Pino). Ver [`docs/observability.md`](./docs/observability.md).

## Rendimiento medido

Benchmark reproducible del replay de un día completo (`npm run benchmark:replay`, con `OperationalRules` activa en cada evento aceptado; detalles en [`docs/performance-baseline.md`](./docs/performance-baseline.md)):

| Escenario                    | Almacén       | Eventos | Mediana (ms) | p95 (ms) | Throughput (ev/s) |
| ---------------------------- | ------------- | ------: | -----------: | -------: | ----------------: |
| Sintético (`100` pacientes)  | Memoria       |     341 |        13,89 |    15,18 |         24 218,75 |
| Sintético (`100` pacientes)  | PostgreSQL 16 |     341 |     4 077,85 | 4 176,51 |             83,23 |
| Oficial local (día completo) | Memoria       |     311 |        13,60 |    14,80 |         22 674,25 |
| Oficial local (día completo) | PostgreSQL 16 |     311 |     5 289,75 | 6 024,70 |             58,42 |

```bash
npm run benchmark:replay -- --dataset=synthetic --storage=memory --iterations=5 --warmup=1
```

## Decisiones técnicas y trade-offs

Todas las decisiones arquitectónicas están registradas en [`docs/decisions/`](./docs/decisions/):

- **[ADR-001](./docs/decisions/ADR-001-hexagonal-architecture.md) — Monolito modular hexagonal:** ofrece separación limpia de capas, pruebas rápidas sin framework y evolución futura sin la complejidad operativa de microservicios.
- **[ADR-002](./docs/decisions/ADR-002-typescript-nestjs.md) — TypeScript strict + NestJS:** tipado fuerte de extremo a extremo, contratos compartidos en monorepo npm workspaces y ecosistema estándar para DI/OpenAPI.
- **[ADR-003](./docs/decisions/ADR-003-persistence-consistency.md) — PostgreSQL + Prisma + `UnitOfWork`:** transacciones ACID reales sobre `processed_events`, `patient_episodes`, `audit_entries`, `saturation_alerts` y `bed_assignments`, con control optimista y migraciones incrementales.
- **[ADR-004](./docs/decisions/ADR-004-local-execution-no-cloud.md) — Ejecución local sin lock-in cloud:** reproducible en minutos con Node.js + Docker Compose (guía opcional de despliegue en [`docs/deployment-guide.md`](./docs/deployment-guide.md)).
- **[ADR-005](./docs/decisions/ADR-005-domain-model-and-time.md) — `ClinicalTime` naive, un episodio por paciente y estados desacoplados:** evita desplazamientos silenciosos por zona horaria/DST y separa el estado clínico del estado de integración externa.

## Seguridad y privacidad

- **Cero vulnerabilidades en dependencias de producción:** verificado con `npm run audit:ci` (`npm audit --omit=dev --audit-level=high`).
- **Guardas automatizadas en CI (`tests/security/security-quality-audit.integration-spec.ts`):** verifican fronteras ADR-001, ausencia de `any`/`@ts-ignore`/`eslint-disable` en producción y cero secretos, rutas personales, `.env`, `docs/local/` ni payloads oficiales rastreados.
- **Sin datos reales de pacientes ni PII en logs o métricas:** todos los identificadores son seudónimos ficticios (`PAC-*`, `EV-*`).
- **Repositorio privado** y respuestas HTTP `500` genéricas sin stack trace (`GlobalExceptionFilter`). Ver [`SECURITY.md`](./SECURITY.md) y [`docs/security-quality-audit.md`](./docs/security-quality-audit.md).

## Limitaciones conocidas

1. **Superficie HTTP actual:** `apps/api` expone `GET /api/health` y Swagger `/docs`; los casos de uso operacionales aún no tienen controladores HTTP inbound (propuesta en [`docs/api-inbound-proposal.md`](./docs/api-inbound-proposal.md)).
2. **Interpretaciones de dominio acotadas al desafío (`Q8`–`Q12` en ADR-005):** un episodio por `paciente_id` (sin reingresos), sin re-triage, `alta`/`hospitalizacion` exigen `inicio_atencion` previo, sin exclusividad de box en el stream de eventos.
3. **Reloj en vivo (`Q14`) y reconciliación periódica (`VF-021`):** el motor usa `Clock` inyectable (`ManualClock`) y la reconciliación `ReconcileBedAssignmentsUseCase` se invoca explícitamente (sin cron/worker en segundo plano).
4. **R6 alerta operacional externa:** las fallas de asignación se persisten en `bed_assignments`, se auditan (`BED_ASSIGNMENT_*`) y emiten métrica estructurada Pino (`BED_CONNECTOR_RESULT`), sin integrar canales externos de notificación (email/Slack/webhook).
5. **Preguntas abiertas no bloqueantes (`Q6`, `Q7`):** artefactos oficiales excluidos sin autorización expresa; postura conservadora de anonimato aplicada en la entrega ([`docs/open-questions.md`](./docs/open-questions.md)).
6. **Fuera de alcance del desafío:** frontend clínico, autenticación/autorización, integraciones clínicas reales y servicios cloud obligatorios.

## Uso de inteligencia artificial

VitalFlow se desarrolló con colaboración multi-agente asistida por IA (**Cursor**, **Claude Code** y orquestación bajo revisión cruzada independiente), con intervención humana del Technical Lead en decisiones clínicas/de alcance (`Q8`–`Q12`, `Q26`, `Q31`, `Q37`) y control de release. **No existen llamadas, SDKs ni dependencias de IA en tiempo de ejecución.** El registro factual completo —propuestas, correcciones detectadas, validaciones ejecutadas y limitaciones— está en [`docs/ai-usage.md`](./docs/ai-usage.md).

## Documentación adicional

Índice completo en [`docs/README.md`](./docs/README.md):

- [Desafío — Problema 5](./docs/challenge.md)
- [Arquitectura](./docs/architecture.md) · [Modelo de dominio](./docs/domain-model.md) · [Diccionario de datos](./docs/data-dictionary.md)
- [Contrato de integración de camas](./docs/integration-contract.md) · [Propuesta HTTP inbound](./docs/api-inbound-proposal.md)
- [Matriz de requisitos y trazabilidad](./docs/requirements-matrix.md) · [Pruebas de aceptación](./docs/acceptance-tests.md) · [Estrategia de pruebas](./docs/testing-strategy.md)
- [Observabilidad](./docs/observability.md) · [Línea base de rendimiento](./docs/performance-baseline.md) · [Auditoría de seguridad y calidad](./docs/security-quality-audit.md)
- [Runbook de defensa técnica](./docs/release-runbook.md) · [Guía de despliegue opcional](./docs/deployment-guide.md) · [Colección Postman](./docs/postman/VitalFlow.postman_collection.json)
- [Preguntas abiertas](./docs/open-questions.md) · [Plan de desarrollo](./docs/development-plan.md) · [ADRs](./docs/decisions/) · [Registro de uso de IA](./docs/ai-usage.md)
