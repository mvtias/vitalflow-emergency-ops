# Estrategia de pruebas

Documento vivo de la pirámide y cobertura de pruebas automatizadas de VitalFlow (`VF-001` a `VF-022`: dominio, aplicación, persistencia PostgreSQL real, resiliencia/caos, observabilidad, benchmark, seguridad, demo determinista y aceptación oficial CA1–CA6).

## Principios

1. Priorizar **comportamiento, invariantes y consistencia** sobre % de cobertura.
2. No inventar fixtures oficiales; cargar `data/official/` solo en local cuando exista autorización de uso.
3. CI debe pasar **sin** archivos oficiales.
4. Reloj de dominio **inyectable** (no `Date.now()` directo en reglas de negocio).
5. No escribir pruebas que solo confirmen artificialmente el código generado por IA.

## Capas de prueba

| Capa                    | Qué valida                                     | Dónde                              | Disponible en CI            |
| ----------------------- | ---------------------------------------------- | ---------------------------------- | --------------------------- |
| Unitarias de dominio    | Priorización, escalamiento, máquina de estados | `apps/api/src/domain/**/*.spec.ts` | Sí (sin oficiales)          |
| Unitarias de aplicación | Orquestación vía puertos mockeados             | `application/**`                   | Sí                          |
| Integración API         | HTTP + Nest + filtros                          | `tests/`                           | Sí (Prisma mockeable)       |
| Integración DB          | Concurrencia, transacciones                    | `tests/` + Postgres servicio       | Sí                          |
| Aceptación oficial      | CA1–CA6 / ejemplos                             | local + gate `data/official`       | No (fixtures excluidos)     |
| Resiliencia / chaos     | 503, latencia, timeouts, concurrencia conector | simulador sembrado (`tests/beds/`) | Sí (semillas deterministas) |
| Rendimiento             | Replay del día                                 | scripts posteriores                | No en CI foundation         |

## Pruebas existentes del dominio (VF-002)

| Suite                                                     | Cubre                                                                   |
| --------------------------------------------------------- | ----------------------------------------------------------------------- |
| `packages/shared/src/contracts/*.spec.ts`                 | Contratos de borde: formas válidas, errores estructurales               |
| `apps/api/src/domain/value-objects/value-objects.spec.ts` | `ClinicalTime`, `TriageCategory`, identificadores                       |
| `apps/api/src/domain/policies/target-time-policy.spec.ts` | Límites del tiempo objetivo                                             |
| `apps/api/src/domain/patient/episode-status.spec.ts`      | Matriz completa estado × evento (30 combinaciones)                      |
| `apps/api/src/domain/patient/patient-episode.spec.ts`     | Ciclo de vida, rechazos sin efectos, espera, escalamiento, instantáneas |
| `apps/api/src/domain/events/events.spec.ts`               | Traducción contrato → dominio, duplicado vs conflicto                   |
| `apps/api/src/domain/beds/bed-assignment.spec.ts`         | Clave idempotente estable y compatible con el contrato                  |
| `apps/api/src/infrastructure/clock/manual-clock.spec.ts`  | Reloj controlado y monotónico                                           |

Fixtures: sintéticos (`apps/api/src/domain/testing/synthetic-events.fixture.ts`, fecha ficticia 2030-01-15), sin contenido oficial.

## Pruebas del motor de eventos (VF-003)

| Suite                                                                 | Cubre                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `application/events/process-emergency-event.use-case.spec.ts`         | Cada tipo de evento, ciclo completo, JSON mal formado, campos inválidos, duplicado, conflicto, regresión temporal, transición inválida, igual timestamp, rechazo sin mutación, fallas de puertos, carrera de idempotencia                                                                     |
| `application/events/ingest-event-stream.use-case.spec.ts`             | Continuidad tras rechazos, contadores, determinismo, interrupción por falla, sin reordenamiento en recepción; fallas de la fuente (lectura, apertura, cierre); modo histórico: desorden real, horas iguales, eventos inválidos, duplicados y conflictos, falla de fuente y de infraestructura |
| `application/events/chronological-order.spec.ts`                      | Plan de orden cronológico: fuente vacía, fuente ya ordenada, números de línea originales                                                                                                                                                                                                      |
| `infrastructure/ingestion/jsonl-file-source.spec.ts`                  | CRLF y líneas vacías; archivo inexistente propagado e informado como falla de la fuente                                                                                                                                                                                                       |
| `infrastructure/persistence/in-memory/in-memory-unit-of-work.spec.ts` | Todo-o-nada, instancias nuevas por lectura, serialización                                                                                                                                                                                                                                     |
| `tests/official-event-processing.integration-spec.ts`                 | Contraste con el dataset oficial local (EJ2–EJ4); se omite si `data/official` no existe; ruta configurable con `VITALFLOW_OFFICIAL_DATA_DIR`                                                                                                                                                  |

Las fallas de puertos se simulan con dobles de prueba que envuelven la unidad de trabajo; no hay código de inyección de fallas en producción.

## Pruebas de persistencia (VF-004)

| Suite                                                                    | Cubre                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `infrastructure/persistence/prisma/processed-event.mapper.spec.ts`       | Round-trip de `ClinicalTime` y de entradas; independencia de la zona horaria del proceso; filas incoherentes                                                                                                                                                                                                                      |
| `infrastructure/persistence/prisma/prisma-processed-event.store.spec.ts` | Contrato con Prisma sin base de datos (`createMany` + `skipDuplicates`, conteo → resultado)                                                                                                                                                                                                                                       |
| `tests/persistence/prisma-processed-event-store.integration-spec.ts`     | PostgreSQL real: inserción, consulta, duplicado, conflicto, conservación del original, rechazados y su reenvío, reinicio del cliente, concurrencia (inserciones paralelas; transacción que confirma o hace rollback), rollback, transacción utilizable tras un duplicado, round-trip de `ClinicalTime`, restricciones de la tabla |
| `tests/persistence/prisma-migrations.integration-spec.ts`                | (VF-004/005) Migración sobre base limpia sin diferencias con `schema.prisma`; migración incremental desde los estados de VF-003 y VF-004 conservando datos; reaplicación sin pendientes                                                                                                                                           |
| `tests/persistence/official-persistent-idempotency.integration-spec.ts`  | Contraste oficial del adaptador: duplicados hasta el corte y del día completo, una fila por `event_id` único, idempotencia tras reinicio, registros iguales a la referencia en memoria                                                                                                                                            |

Base de pruebas aislada (`tests/persistence/test-database.ts`): cada suite crea un esquema `vf_test_<aleatorio>`, aplica `prisma migrate deploy` y al terminar elimina solo ese esquema; no toca `public`, no borra volúmenes ni usa `migrate reset`. La URL sale de `DATABASE_URL` (entorno o, solo esa variable, `.env`). Con `CI=true` la base es obligatoria: sin URL o con `VITALFLOW_SKIP_DB_TESTS=1`, la suite falla. Fuera de CI, `VITALFLOW_SKIP_DB_TESTS=1` o la falta de URL omiten la suite con un aviso visible; una URL sin servidor disponible hace fallar la suite.

## Pruebas de persistencia de episodios y unidad de trabajo (VF-005)

| Suite                                                                     | Cubre                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `infrastructure/persistence/prisma/patient-episode.mapper.spec.ts`        | Round-trip de cada estado y de la evidencia de escalamiento; filas que el dominio no acepta → error de infraestructura                                                                                                                                                                                                                     |
| `infrastructure/persistence/prisma/prisma-adapters.spec.ts`               | Contrato con Prisma sin base: inserción y actualización con versión, episodio cerrado, auditoría, opciones de la unidad de trabajo                                                                                                                                                                                                         |
| `tests/persistence/prisma-patient-episode-repository.integration-spec.ts` | PostgreSQL real: cada estado, hora de pared y evidencia, reconexión, versión obsoleta, episodio cerrado, creación concurrente                                                                                                                                                                                                              |
| `tests/persistence/prisma-engine.integration-spec.ts`                     | Motor sobre `PrismaUnitOfWork`: ciclo completo, hospitalización, rechazos sin mutación (transición inválida, regresión temporal, segunda llegada, alta sin llegada, episodio cerrado), duplicado, conflicto, rollback conjunto ante falla de auditoría o repositorio, reprocesamiento tras falla, dos transacciones sobre la misma versión |
| `tests/persistence/official-persistent-engine.integration-spec.ts`        | Contraste oficial del motor sobre PostgreSQL: corte, día completo idéntico a la referencia en memoria, auditoría por evento, reprocesamiento tras reconexión sin efectos de negocio                                                                                                                                                        |

El episodio de prueba en cada estado se construye con transiciones del dominio (`domain/testing/episode-states.fixture.ts`); la evidencia de escalamiento es sintética y no implementa la política de VF-007.

## Pruebas de la cola de espera (VF-006)

| Suite                                                          | Cubre                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `domain/queue/waiting-queue.spec.ts`                           | Cola vacía, inclusión/exclusión por estado, C1 vs C5, mayor espera, desempate por llegada y por `paciente_id` (independiente de la configuración regional), determinismo ante permutaciones, categoría efectiva ≠ original, SLA contra la original, objetivo igualado/excedido, C1 = 0, instantes inválidos, sin mutaciones, motivos |
| `application/queue/get-waiting-queue.use-case.spec.ts`         | Una sola hora de evaluación y una sola lectura; cola desde el estado del motor; sin mutación; forma externa                                                                                                                                                                                                                          |
| `infrastructure/config/target-times.loader.spec.ts`            | Carga y validación de `tiempos_objetivo.json` (válido, contrato inválido, JSON inválido, inexistente)                                                                                                                                                                                                                                |
| `tests/persistence/prisma-waiting-queue.integration-spec.ts`   | PostgreSQL real: exclusiones, orden Q5, escalamiento existente, determinismo, sin mutaciones, instante inválido                                                                                                                                                                                                                      |
| `tests/persistence/official-waiting-queue.integration-spec.ts` | Contraste oficial completo con escalamientos (VF-007): cola exacta de 25 pacientes a las 12:00 y 4 seleccionados a las 11:05 (orden, categoría efectiva, escalada y motivo), auditoría e idempotencia de la reevaluación                                                                                                             |

Los objetivos de las pruebas unitarias son sintéticos y distintos de los oficiales, para demostrar que no hay valores en código.

## Pruebas del escalamiento (VF-007)

| Suite                                                          | Cubre                                                                                                                                                                        |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain/policies/escalation-policy.spec.ts`                    | Límites exactos por categoría (igual al umbral no escala, +1 escala), C1/C2 nunca, un paso, una vez, estados no elegibles, instante anterior al triage, motivo, sin mutación |
| `application/escalation/evaluate-escalations.use-case.spec.ts` | Una lectura del reloj, auditoría, idempotencia, cola con categoría efectiva, re-evaluación sobre estado vigente, rollback ante falla de auditoría                            |
| `tests/persistence/prisma-escalation.integration-spec.ts`      | PostgreSQL real: evidencia completa y round-trip, evaluaciones repetidas, rollback y reintento, evaluadores concurrentes (conflicto optimista), paciente ya en atención      |

## Pruebas de saturación (VF-008)

| Suite                                                                     | Cubre                                                                                                                                                                                                          |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain/alerts/saturation-policy.spec.ts`                                 | Umbral 4/5, otras categorías y estados, categoría efectiva tras escalamiento, ventana de 59/60 min, hora calendario, mismo minuto, bajada y re-subida, saturación sostenida, instantes inválidos, determinismo |
| `application/alerts/operational-rules.spec.ts`                            | Alerta en el evento que alcanza el umbral, enfriamiento, Q28 (duplicados y rechazos), Q29, escalamiento en la hora del evento, Q31 (evento tardío), rollback y motor sin reglas                                |
| `infrastructure/persistence/prisma/prisma-saturation-alert.store.spec.ts` | Contrato con Prisma sin base: bloqueo antes de leer, inserción, listado y filas inválidas                                                                                                                      |
| `tests/persistence/prisma-saturation-alerts.integration-spec.ts`          | PostgreSQL real: alerta y auditoría en la transacción, reconexión, rollback, evaluaciones concurrentes con barrera (falla si se quita el bloqueo) y restricciones                                              |
| `tests/persistence/official-saturation-alerts.integration-spec.ts`        | Contraste oficial: alertas del día completo idénticas a EJ6, sin omisiones, reprocesamiento sin alertas nuevas y EJ1/EJ5 con el motor completo                                                                 |

## Pruebas de concurrencia (VF-011)

| Suite                                                                 | Cubre                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `application/transactions/retrying-unit-of-work.spec.ts`              | Reintento del trabajo completo, falla no transitoria, agotamiento con causa, espera por defecto, opciones inválidas                                                                                                                                                                                                  |
| `infrastructure/persistence/prisma/transient-failure.spec.ts`         | Clasificación de conflicto optimista, P2034, P2010 con SQLSTATE, errores desconocidos con SQLSTATE, P2002/P2028 no transitorios                                                                                                                                                                                      |
| `application/alerts/operational-rules.spec.ts`                        | Q33: bloqueo de evaluación antes de leer el episodio; duplicados y motor sin reglas no lo toman                                                                                                                                                                                                                      |
| `tests/persistence/prisma-concurrency.integration-spec.ts`            | PostgreSQL real, dos clientes, entrelazados forzados con barreras: actualización perdida escalamiento/evento (sin y con reintentos), creación concurrente del episodio, interbloqueo real sin Q33 (clasificado y recuperado), eventos concurrentes con Q33 sin reintentos, reintentos agotados sin efectos parciales |
| `tests/persistence/official-concurrent-ingestion.integration-spec.ts` | Dos motores re-entregan en paralelo el stream oficial completo: estado, auditoría de negocio y alertas idénticos a un motor secuencial (efecto único por evento)                                                                                                                                                     |

## Pruebas del replay (VF-013)

| Suite                                                   | Cubre                                                                                                                                                           |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `application/replay/replay-to-cutoff.use-case.spec.ts`  | Selección hasta el corte, instante sin corte, conteos y rechazos, escalamientos en el corte, modo cronológico, omisiones Q31, determinismo, replay interrumpido |
| `application/replay/golden-comparison.spec.ts`          | Diferencias por campo, rechazos como conjunto, orden relativo y exacto, motivo, replay interrumpido, casos desde el contrato                                    |
| `tests/persistence/official-replay.integration-spec.ts` | PostgreSQL real: los tres casos golden oficiales sin diferencias en ambos modos y dos replays idénticos                                                         |

## Pruebas de caos y resiliencia del conector de camas (VF-010 / VF-016)

| Suite                                                  | Cubre                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `application/beds/assign-bed.use-case.spec.ts`         | Política `BED_CONNECTOR_POLICY`: éxito inmediato, 503×2→200, 3×503→`PENDING_BOX`, `TIMEOUT` reintentable, `TRANSPORT_ERROR` no reintentable con conteo real de intentos (`attempts === 1`)                                                                                                                                                                             |
| `tests/beds/http-bed-connector.integration-spec.ts`    | Conector HTTP contra `apps/beds-simulator` real: asignación e idempotencia, CA5 (`503→503→200`), CA6 (`3×503→PENDING_BOX`), recuperación post-`TIMEOUT`, `409` sin doble box, timeout en `GET /estado`                                                                                                                                                                 |
| `tests/beds/beds-chaos-resilience.integration-spec.ts` | Suite determinista de caos (S1–S8, Q34): reproducibilidad exacta por semilla, recuperación/reconciliación tras `PENDING_BOX` vía `GET /estado` con misma clave, coexistencia `PENDING_BOX`/remoto post-timeout (C3), 10 conectores concurrentes sobre un paciente, ráfaga concurrente mixta, puerto cerrado, HTTP hostil/corrupto, reinicio y timeout de `GET /estado` |

## Pruebas de la bitácora (VF-012)

| Suite                                                                 | Cubre                                                                                                                               |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `application/audit/audit-trail.queries.spec.ts`                       | Explicación de escalamiento, línea de tiempo ordenada, rechazos, participación en alertas, evidencia incompleta, filtros en memoria |
| `infrastructure/persistence/prisma/prisma-audit-trail.reader.spec.ts` | Mapeo y validación de filas, consulta con filtros y límite sin base                                                                 |
| `tests/persistence/prisma-audit-trail.integration-spec.ts`            | PostgreSQL real: misma explicación que en memoria, filtros y orden, filas fuera del contrato                                        |
| `tests/persistence/official-audit-trail.integration-spec.ts`          | Escalamientos oficiales de 11:05 explicados con su motivo; bitácora igual al estado persistido                                      |

## Pruebas de observabilidad y métricas (VF-014)

| Suite                                                                 | Cubre                                                                                                                                                |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `application/observability/queue-metrics.spec.ts`                     | Cola vacía, profundidad por categoría efectiva, brechas SLA por categoría original, ausencia de PII                                                  |
| `application/observability/operational-metrics.collector.spec.ts`     | Instantánea inicial, agregación de cola/alertas/escalamientos/eventos/503 (`rate503`), `emitMetricSafely` y `NOOP_METRICS_SINK`                      |
| `application/observability/observable-bed-assignment.gateway.spec.ts` | Clasificación de los 4 resultados de intento HTTP, medición de duración con reloj inyectable, ausencia de PII                                        |
| `infrastructure/observability/structured-logger-metrics.sink.spec.ts` | Formato JSON compatible con Pino (`vitalflow.metric`) y difusión aislada de fallas en `CompositeMetricsSink`                                         |
| `tests/observability/operational-metrics.integration-spec.ts`         | Integración completa: profundidad de cola, brechas SLA, alertas de saturación, tasa exacta `503` contra `apps/beds-simulator`, rollback sin fantasma |

## Pruebas del registro de asignación de box (VF-021)

- Unitarias: transición de dominio (`bed-assignment-record.spec.ts`), registro y reconciliación con unidad de trabajo en memoria (`bed-assignment-recording.spec.ts`), contrato del adaptador Prisma y mapeo de filas (`prisma-bed-assignment.store.spec.ts`).
- PostgreSQL real (`tests/persistence/prisma-bed-assignments.integration-spec.ts`): pendiente persistido con auditoría por intento y explicación en `AuditTrailQueries`; paso a asignado con versión nueva; escritura con versión vencida rechazada y convergencia con `RetryingUnitOfWork`; CHECK de coherencia; reconciliación contra `GET /estado` del simulador real.
- Migración incremental desde el estado previo a VF-021 sin pérdida de datos (`prisma-migrations.integration-spec.ts`).
- Aceptación oficial: CA5/CA6 verifican el registro persistente y la ausencia de regresión (paciente en `WAITING_CARE`, primero en la cola).

## Mapeo requisito → pruebas futuras

> Numeración previa del repositorio; ver equivalencia con el enunciado en [requirements-matrix.md](./requirements-matrix.md#1-equivalencia-de-numeración).

| Req.    | Prueba futura                                  | Issue      |
| ------- | ---------------------------------------------- | ---------- |
| R1      | Reintentos y recuperación del motor durable    | VF-011     |
| R2      | Golden de rechazos de ciclo de vida            | VF-015     |
| R3      | Golden de cola completa con escalamientos      | VF-015     |
| R4      | Objetivos C1–C5                                | VF-006/007 |
| R5      | Escalamiento en el replay integral             | VF-013/015 |
| R6      | Camas: 3s, 2 retries, clave, sin doble box     | VF-009/010 |
| R7      | Alertas de saturación en el replay integral    | VF-013/015 |
| CA1–CA2 | Golden file @ 11:05                            | VF-015     |
| CA3–CA4 | Conteos + cola @ 12:00                         | VF-015     |
| CA5     | Timestamps de saturación (validación integral) | VF-015     |
| CA6     | Conector resiliente                            | VF-010/016 |

## Capacidades que la fundación debe preservar

- Inyección de dependencias Nest para puertos (reloj, repositorio, cliente de camas).
- Sustitución de Prisma detrás de puertos (dominio sin Prisma).
- Simulador HTTP intercambiable (`BEDS_SIMULATOR_URL`).
- Correlación en logs (`x-correlation-id`).
- Replay determinista de JSONL (archivo → casos de uso).

## Evidencias

- Resultados CI: Actions del repo privado.
- Cobertura de scaffolding: no es evidencia de dominio.
- Informes con datos oficiales: solo en `docs/local/`.
