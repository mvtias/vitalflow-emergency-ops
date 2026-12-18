# Matriz de requisitos y trazabilidad

Requisito oficial → issue → componente → implementación → prueba → evidencia → resultado.

**Fuentes:** enunciado oficial del Problema 5 (reglas R1–R7 y criterios CA1–CA6, provistos por el
responsable del proyecto) y archivos locales `data/official/*` (casos `EJ*` de
`ejemplos_aceptacion.json`). Ningún criterio se elimina por diferencias de numeración.

Leyenda de estado: **Pendiente** · **Parcial** (base del modelo lista; falta el motor del issue
indicado) · **Implementado** · **Validado** (prueba oficial o equivalente ejecutada).

## 1. Equivalencia de numeración

Hasta VF-001 el repositorio usó una numeración propia inferida de los archivos. Desde VF-002 la
numeración canónica es la del **enunciado**; los casos del JSON se identifican como `EJ1–EJ6`.

| Canónico (enunciado)            | Numeración previa del repo | Casos JSON relacionados |
| ------------------------------- | -------------------------- | ----------------------- |
| R1 Procesamiento de eventos     | R1 + R2                    | EJ2, EJ3, EJ4           |
| R2 Tiempos objetivo             | R4                         | —                       |
| R3 Orden de la cola             | R3                         | EJ1, EJ5                |
| R4 Escalamiento                 | R5                         | EJ1, EJ5                |
| R5 Sistema de camas             | R6                         | —                       |
| R6 Continuidad operacional      | (parte de R6)              | —                       |
| R7 Saturación                   | R7                         | EJ6                     |
| CA1 Orden de atención           | CA1                        | EJ1                     |
| CA2 Escalamiento                | CA2                        | EJ1                     |
| CA3 Duplicados                  | (parte de CA3)             | EJ3                     |
| CA4 Evento inválido             | (parte de CA3)             | EJ4                     |
| CA5 Recuperación de integración | (parte de CA6)             | —                       |
| CA6 Falla persistente           | (parte de CA6)             | —                       |
| —                               | CA3 (contadores)           | EJ2, EJ3, EJ4           |
| —                               | CA4 (cola 12:00)           | EJ5                     |
| —                               | CA5 (alertas)              | EJ6                     |

### Casos del JSON (`ejemplos_aceptacion.json`)

| ID  | Bloque / campo                                       | Qué se verifica                                      |
| --- | ---------------------------------------------------- | ---------------------------------------------------- |
| EJ1 | `criterios_1_y_2.cola_esperada` @ corte              | Orden, categoría efectiva, escalada y motivo         |
| EJ2 | `dia_completo.eventos_hasta_el_corte`                | Eventos procesados hasta el corte                    |
| EJ3 | `dia_completo.duplicados_ignorados`                  | Duplicados ignorados hasta el corte                  |
| EJ4 | `dia_completo.rechazados`                            | Ids de eventos rechazados hasta el corte             |
| EJ5 | `dia_completo.cola_esperada`                         | Cola completa al corte                               |
| EJ6 | `dia_completo.alertas_saturacion_a_lo_largo_del_dia` | Timestamps de alertas de saturación del día completo |

## 2. Reglas R1–R7

| ID  | Descripción                                                                                | Issue(s)               | Componente / implementación                                                                                                                                                                                                                                                                        | Prueba                                                                                                                                                                                                                                                                                                     | Impl.                     | Validación                                                                | Observaciones                                                                                                                                                                                                     |
| --- | ------------------------------------------------------------------------------------------ | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | Eventos válidos; duplicado sin efectos; inválido se rechaza e informa                      | VF-002/003/004/005     | Contratos + dominio (VF-002); `application/events/process-emergency-event.use-case.ts`, `ingest-event-stream.use-case.ts` (VF-003); adaptadores en memoria; `infrastructure/persistence/prisma/*` (VF-004/005: almacén de eventos, repositorio de episodios, auditoría mínima, `PrismaUnitOfWork`) | Specs de VF-002 + `process-emergency-event.use-case.spec.ts`, `ingest-event-stream.use-case.spec.ts`, `tests/official-event-processing.integration-spec.ts`, `tests/persistence/*.integration-spec.ts` (PostgreSQL real)                                                                                   | Implementado (PostgreSQL) | Unitaria + PostgreSQL real + contraste oficial local                      | Motor conectado a `PrismaUnitOfWork` (VF-005); reintentos y recuperación avanzados en VF-011                                                                                                                      |
| R2  | Objetivo triage → inicio por categoría desde `tiempos_objetivo.json`                       | VF-002/006             | `shared/contracts/target-times.ts`, `domain/policies/target-time-policy.ts`, `infrastructure/config/target-times.loader.ts`, `PatientEpisode.waitingMinutesAt`, `ManualClock`                                                                                                                      | `target-time-policy.spec.ts`, `target-times.spec.ts`, `target-times.loader.spec.ts`, `patient-episode.spec.ts`, `official-waiting-queue.integration-spec.ts`                                                                                                                                               | Implementado              | Unitaria + carga oficial local                                            | Límite: igual al objetivo no excede. Carga en runtime desde `tiempos_objetivo.json` (VF-006)                                                                                                                      |
| R3  | Cola por categoría efectiva; a igual categoría, mayor espera                               | VF-006                 | `domain/queue/waiting-queue.ts` (`buildWaitingQueue`), `application/queue/get-waiting-queue.use-case.ts`, `PrismaWaitingEpisodesReader`                                                                                                                                                            | `waiting-queue.spec.ts`, `get-waiting-queue.use-case.spec.ts`, `tests/persistence/prisma-waiting-queue.integration-spec.ts`, `tests/persistence/official-waiting-queue.integration-spec.ts`                                                                                                                | Implementado              | Unitaria + PostgreSQL real + contraste oficial completo (EJ1, EJ5)        | Desempate Q5. La cola usa la categoría efectiva persistida por VF-007; no decide escalamientos                                                                                                                    |
| R4  | C3–C5 suben un paso si espera > 2× objetivo; una vez; registrar motivo                     | VF-002/007             | `domain/policies/escalation-policy.ts` (`EscalationPolicy`), `application/escalation/evaluate-escalations.use-case.ts`, `PatientEpisode.recordEscalation`, `EscalationRecord`, auditoría `CATEGORY_ESCALATED`                                                                                      | `escalation-policy.spec.ts`, `evaluate-escalations.use-case.spec.ts`, `patient-episode.spec.ts`, `tests/persistence/prisma-escalation.integration-spec.ts`, `tests/persistence/official-waiting-queue.integration-spec.ts`                                                                                 | Implementado              | Unitaria + PostgreSQL real + contraste oficial completo (EJ1, EJ5)        | Umbral estricto contra la categoría original; escalamiento en el instante de evaluación (Q25); inicio de atención anterior al escalamiento rechazado (Q26)                                                        |
| R5  | Simulador `POST /asignar`, `GET /estado`; conector 3 s, 2 reintentos, sin doble asignación | VF-002/009/010/015/016 | `shared/contracts/beds.ts` (`BEDS_CONTRACT`, `BED_CONNECTOR_POLICY`), `bedAssignmentKeyFor`, puerto `BedAssignmentGateway`; simulador HTTP `apps/beds-simulator` (VF-009); conector `HttpBedAssignmentGateway` + `AssignBedUseCase` (VF-010)                                                       | `beds.spec.ts`, `bed-assignment.spec.ts`, `apps/beds-simulator/src/*.spec.ts`, `assign-bed.use-case.spec.ts`, `tests/beds/http-bed-connector.integration-spec.ts`, `tests/beds/beds-chaos-resilience.integration-spec.ts`, `tests/acceptance/official-acceptance.integration-spec.ts`                      | Implementado              | Unitaria + HTTP local + caos + aceptación oficial (CA5)                   | Simulador (VF-009), conector (VF-010), caos/concurrencia/reconciliación Q34 (VF-016) y aceptación CA5 (VF-015) validados                                                                                          |
| R6  | Reintentos agotados ⇒ pendiente de box, sigue en cola, falla registrada                    | VF-010/015/016/021     | `BedAssignmentStatus.PENDING_BOX`; `AssignBedUseCase` agota intentos ⇒ `PENDING_BOX` (con intentos reales) sin mutar episodio clínico ni alterar la cola; `BedAssignmentRecorder` (VF-021: `bed_assignments` + auditoría `BED_ASSIGNMENT_*`), `ReconcileBedAssignmentsUseCase`                     | `assign-bed.use-case.spec.ts`, `bed-assignment-recording.spec.ts`, `tests/beds/http-bed-connector.integration-spec.ts`, `tests/beds/beds-chaos-resilience.integration-spec.ts`, `tests/persistence/prisma-bed-assignments.integration-spec.ts`, `tests/acceptance/official-acceptance.integration-spec.ts` | Implementado (PostgreSQL) | Unitaria + HTTP local + caos + PostgreSQL real + aceptación oficial (CA6) | `PENDING_BOX` y continuidad en cola validados (CA6, VF-015/016); falla persistida en `bed_assignments` y auditada por intento, paciente en `WAITING_CARE`; reconciliación con `GET /estado`. Q37 cerrada (VF-021) |
| R7  | ≥ 5 personas C3 esperando ⇒ alerta; máx. una por hora                                      | VF-008                 | `domain/alerts/saturation-policy.ts` (`evaluateSaturation`), `application/alerts/operational-rules.ts` (`OperationalRules`, tras cada evento aceptado), `ListSaturationAlertsUseCase`, `PrismaSaturationAlertStore` (tabla `saturation_alerts`)                                                    | `saturation-policy.spec.ts`, `operational-rules.spec.ts`, `prisma-saturation-alert.store.spec.ts`, `tests/persistence/prisma-saturation-alerts.integration-spec.ts`, `tests/persistence/official-saturation-alerts.integration-spec.ts`                                                                    | Implementado              | Unitaria + PostgreSQL real + contraste oficial completo (EJ6)             | Categoría efectiva C3 en espera ≥ 5; ventana móvil de 60 min inclusiva (Q3); Q28–Q31                                                                                                                              |

## 3. Criterios de aceptación CA1–CA6 (enunciado)

| ID  | Descripción                                                 | Issue(s)               | Prueba prevista                   | Impl.                     | Validación                                                      | Observaciones                                                                                                                                                                                                                                                                        |
| --- | ----------------------------------------------------------- | ---------------------- | --------------------------------- | ------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| CA1 | Orden de atención a las 11:05 (4 pacientes)                 | VF-006/007/015         | Aceptación EJ1                    | Implementado              | Validado en local (aceptación integral VF-015, PostgreSQL real) | `official-acceptance.integration-spec.ts`: orden relativo y categoría efectiva de los pacientes nombrados sin diferencias                                                                                                                                                            |
| CA2 | Escalamiento por espera > 2× objetivo con motivo registrado | VF-007/015             | Aceptación EJ1                    | Implementado              | Validado en local (aceptación integral VF-015, PostgreSQL real) | Escalada y motivo coinciden; motivo y categoría destino persistidos en el episodio                                                                                                                                                                                                   |
| CA3 | Procesar dos veces = procesar una vez (estado de negocio)   | VF-003/004/005/011/015 | Integración + EJ2/EJ3             | Implementado (PostgreSQL) | Validado en local (aceptación integral VF-015)                  | Conteos y duplicados al corte; reprocesar el tramo sobre el mismo almacén no acepta nada y deja idénticos episodios (con versión), decisiones, alertas y cola                                                                                                                        |
| CA4 | Alta antes del triage se rechaza e informa                  | VF-003/005/015         | Unitaria + EJ4                    | Implementado (PostgreSQL) | Validado en local (aceptación integral VF-015)                  | Rechazos al corte iguales como conjunto, todos de estado; cada uno persistido con código y una auditoría `EVENT_REJECTED`                                                                                                                                                            |
| CA5 | Falla, falla, éxito ⇒ una sola asignación                   | VF-009/010/015/016     | Aceptación integral + resiliencia | Implementado              | Validado en local (simulador real + PostgreSQL real)            | Para el primero de la cola calculada: 503, 503, 200 ⇒ `ASSIGNED` en 3 intentos y una asignación en `GET /estado`; repetir con la misma clave devuelve el mismo box; la cola no cambia. Caos sembrado y concurrencia en VF-016                                                        |
| CA6 | Sistema de camas caído ⇒ pendiente de box y sigue en cola   | VF-010/015/016/021     | Aceptación integral + resiliencia | Implementado              | Validado en local (simulador real + PostgreSQL real)            | 503 persistente ⇒ `PENDING_BOX` en 3 intentos, 0 asignaciones remotas, episodio `WAITING_CARE` sin box clínico y paciente primero en la cola; el pendiente queda persistido en `bed_assignments` con 3 auditorías `BED_ASSIGNMENT_ATTEMPTED` y una `BED_ASSIGNMENT_PENDING` (VF-021) |

## 4. Casos del JSON EJ1–EJ6

| ID  | Issue(s)       | Impl.                     | Validación        | Observaciones                                                                                                                                                                           |
| --- | -------------- | ------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| EJ1 | VF-006/007/015 | Implementado              | Validado en local | Los 4 pacientes seleccionados a las 11:05 coinciden en orden relativo, categoría efectiva, escalada y motivo. Parser endurecido (M2) y aceptación integral en VF-015                    |
| EJ2 | VF-003/015     | Implementado (en memoria) | Validado en local | 161 recibidos hasta el corte (`official-event-processing.integration-spec.ts`; se omite sin archivos oficiales)                                                                         |
| EJ3 | VF-003/004/015 | Implementado (PostgreSQL) | Validado en local | 5 duplicados hasta el corte en memoria (VF-003), en el adaptador (VF-004) y en el motor sobre PostgreSQL (VF-005)                                                                       |
| EJ4 | VF-003/005/015 | Implementado (PostgreSQL) | Validado en local | Los 4 rechazos coinciden en contenido y orden; todos son `INVALID_TRANSITION`; reproducidos también con el motor sobre PostgreSQL (VF-005)                                              |
| EJ5 | VF-006/007/015 | Implementado              | Validado en local | Coincidencia exacta de la cola de 25 pacientes a las 12:00: orden, categoría efectiva y marca de escalamiento (6 escalados)                                                             |
| EJ6 | VF-008/015     | Implementado              | Validado en local | Las alertas del día completo coinciden exactamente con las oficiales (mismas horas y orden), con el motor completo sobre PostgreSQL; reprocesar tras reconectar no emite alertas nuevas |

## 5. Fundación (fuera de reglas del desafío)

| ID  | Ítem                  | Estado |
| --- | --------------------- | ------ |
| F1  | Monorepo + API NestJS | Hecho  |
| F2  | `GET /api/health`     | Hecho  |
| F3  | Swagger `/docs`       | Hecho  |
| F4  | Prisma + PostgreSQL   | Hecho  |
| F5  | Workflow CI           | Hecho  |

## 6. Evidencia VF-002

- Rama `feature/VF-002-domain-contracts`; pruebas unitarias ejecutadas en local (ver
  `docs/ai-usage.md`, entrada VF-002).
- Modelo y decisiones: [domain-model.md](./domain-model.md), [ADR-005](./decisions/ADR-005-domain-model-and-time.md) (aceptado; decisiones Q8–Q12).
- Auditoría independiente de Cursor: GO CONDICIONADO, sin correcciones obligatorias de código. Condición cumplida: el Technical Lead aceptó Q8–Q12.
- Hallazgo diferido M2 (rigor de `parseAcceptanceExamples`) → VF-015, asociado a EJ1–EJ6.
- Informe detallado con verificación contra datos oficiales: solo local (`docs/local/`).

## 7. Evidencia VF-003

- Motor de eventos en `apps/api/src/application/events/`; adaptadores en memoria (no definitivos) en `apps/api/src/infrastructure/persistence/in-memory/`.
- Contraste con el dataset oficial local: hasta el corte, recibidos, duplicados y rechazos coinciden con `ejemplos_aceptacion.json`; día completo sin rechazos estructurales, conflictos ni interrupciones.
- Modo histórico cronológico (Q15): reproduce los resultados oficiales hasta el corte y coincide línea a línea con la ingestión secuencial en el día completo (el archivo no tiene inversiones de `fecha_hora`). El desorden cronológico real se prueba con datos sintéticos.
- Fallas de la fuente (apertura, lectura, archivo inexistente) se informan como `SOURCE` sin perder lo confirmado.
- Detalle y cifras: `docs/ai-usage.md` (entrada VF-003) e informe local.
- Auditoría independiente de Cursor: GO; Q14–Q17 aprobadas; integrado en `develop` (`486b93e`).

## 8. Evidencia VF-004

- Tabla `processed_events` (migración `20261216120000_vf004_processed_events`), clave primaria sobre `event_id` y restricciones de integridad (precisión de minuto; coherencia resultado/código).
- Adaptador `PrismaProcessedEventStore`: `insertIfAbsent` con `INSERT ... ON CONFLICT DO NOTHING` (`createMany` + `skipDuplicates`); nunca actualiza; no aborta la transacción ante un duplicado.
- Pruebas contra PostgreSQL real en esquemas aislados (`tests/persistence/`): duplicado, conflicto, conservación del original, rechazados (Q16), reinicio del cliente, concurrencia, rollback, round-trip de `ClinicalTime`, migración limpia e incremental desde VF-003. Se ejecutan en CI (la base es obligatoria con `CI=true`).
- Contraste oficial del adaptador: duplicados hasta el corte y del día completo, un registro por `event_id` único y conservación tras reinicio. Lo demuestra el adaptador; la garantía de extremo a extremo del motor queda pendiente (Q18).

## 9. Evidencia VF-005

- Migración `20261216180000_vf005_patient_episodes_audit`: `patient_episodes` (todos los campos de `PatientEpisodeSnapshot`, incluida la evidencia de escalamiento; `version` técnica) y `audit_entries` (solo `AuditEntry`, de solo inserción).
- `PrismaPatientEpisodeRepository` (control optimista, Q19 aceptada), `PrismaAuditLog` y `PrismaUnitOfWork`: evento, episodio y auditoría en la misma transacción.
- Pruebas contra PostgreSQL real: cada estado, round-trip completo, reconexión, ciclo completo, alta y hospitalización, rechazos sin mutación, duplicado, conflicto, regresión temporal, rollback conjunto ante falla de repositorio o auditoría, reprocesamiento tras falla, actualizaciones concurrentes incompatibles, migración limpia e incremental desde VF-003 y VF-004.
- Contraste oficial del motor sobre PostgreSQL: corte (161 eventos, 5 duplicados y los 4 rechazos en orden), día completo idéntico línea a línea a la referencia en memoria (311 eventos, 302 ids únicos, 9 duplicados, 102 episodios con los mismos estados e instantáneas) y reprocesamiento tras reconexión sin efectos de negocio (311 duplicados, +311 entradas `EVENT_DUPLICATE_IGNORED`, Q21 aceptada).
- Decisiones cerradas: Q19 y Q21 aceptadas por el arquitecto coordinador; Q20 informativa. No se declara validación integral del desafío antes de VF-015.
- Limitaciones diferidas a **VF-011** (no implementadas anticipadamente): reintentos automáticos, recuperación ante conflictos, contención prolongada, decisiones de rechazo sobre estados concurrentes y garantías avanzadas entre procesos.

## 10. Evidencia VF-006

- Proyección pura `buildWaitingQueue` (dominio) con el orden de Q5; caso de uso `GetWaitingQueueUseCase` con una sola hora de evaluación; puerto `WaitingEpisodesReader` y adaptadores PostgreSQL y en memoria; objetivos cargados de `tiempos_objetivo.json` validado (`loadTargetTimePolicy`).
- La cola no es una entidad persistida: se proyecta desde `patient_episodes` (`WAITING_CARE`) con el mapeador de VF-005.
- Control Q24: la proyección rechaza con `InvalidDurationError` cualquier instante de evaluación anterior al triage o anterior a un escalamiento ya registrado (`escalation.escalatedAt`) de algún paciente en espera.
- Contraste oficial (eventos procesados hasta cada corte con el motor sobre PostgreSQL; expectativas solo comparadas): conjunto exacto de 25 pacientes en espera a las 12:00 (19 no escalados coinciden en categoría y orden relativo; 6 pendientes de VF-007) y subconjunto oficial de 4 pacientes a las 11:05 (3 no escalados coinciden en categoría y orden relativo; 1 pendiente de VF-007).
- Decisiones cerradas: Q5 y Q22–Q24 aprobadas por el arquitecto coordinador.
- El cierre de VF-006 corresponde al motor de cola; **la coincidencia completa de EJ1 y EJ5 (incluyendo pacientes escalados) queda registrada expresamente como criterio pendiente de integración en VF-007 (#11)** y validación integral en VF-015.

## 11. Evidencia VF-007

- Política pura `EscalationPolicy` (dominio): C3–C5 en espera, sin escalamiento previo, espera **estrictamente** mayor a 2 × objetivo de la categoría original (desde `tiempos_objetivo.json`); sube un nivel; motivo con el patrón de umbrales del enunciado y valores reales.
- Caso de uso `EvaluateEscalationsUseCase`: una sola lectura del reloj; por candidato, una unidad de trabajo que relee el episodio, re-evalúa, registra (`recordEscalation`), guarda y audita `CATEGORY_ESCALATED` en la misma transacción. Idempotente. Sin cambios de esquema: usa las columnas de evidencia de VF-005.
- Pruebas: límites exactos por categoría, C1/C2 nunca escalan, un solo paso, una vez por episodio, estados no elegibles, instante anterior al triage (Q24), evaluaciones repetidas, persistencia completa sobre PostgreSQL, rollback ante falla de auditoría con reintento, evaluadores concurrentes (conflicto optimista sin duplicar) y re-evaluación sobre estado vigente.
- Contraste oficial (eventos hasta cada corte, escalamientos evaluados en el corte, cola en el mismo instante; expectativas solo comparadas): coincidencia exacta de la cola de 25 pacientes a las 12:00 (orden, categoría efectiva y 6 escalados) y de los 4 seleccionados a las 11:05, incluido el motivo del paciente escalado. Una nueva evaluación en el mismo corte no escala ni audita.
- Q26 (aprobada por el Technical Lead): `PatientEpisode.apply` rechaza con `TEMPORAL_REGRESSION` un `inicio_atencion` anterior al escalamiento registrado, sin mutar estado, evidencia ni versión; igual es válido; la restauración rechaza instantáneas temporalmente incoherentes. Pruebas sintéticas de dominio, motor en memoria y PostgreSQL (rechazo persistido, reenvío como duplicado, fila incoherente no restaurable).
- Decisiones: Q25 y Q27 aprobadas por el arquitecto coordinador; Q26 aprobada por el Technical Lead. Alertas de saturación: VF-008 (§13).

## 12. Evidencia VF-009

- Simulador local independiente en `apps/beds-simulator/` (`POST /asignar`, `GET /estado`, `GET /health`), reutilizando `BEDS_CONTRACT`, `parseAssignBedRequest`, `AssignBedResponse` y `BedsStatusResponse` de `@vitalflow/shared` (ADR-005 / Q12).
- Generador pseudoaleatorio determinista (Mulberry32 + hash FNV-1a de `BEDS_SIMULATOR_SEED`), latencia `0–6000 ms` dividida por 10 en modo rápido (`BEDS_SIMULATOR_FAST_MODE`), tasa de fallas `503` de `1/5`, idempotencia por `clave`, prohibición estricta de doble asignación por paciente, serialización de concurrencia libre de deadlocks (locks por clave y paciente) y protección ante timeout / respuesta perdida del cliente.
- Decisiones técnicas propias del simulador documentadas en `docs/integration-contract.md` (sin capacidad máxima inventada; `409 Conflict` ante misma clave con otro paciente o mismo paciente con otra clave; estado en memoria que reinicia vacío al reiniciar el proceso).
- Identificadores de prueba sintéticos (`PAC-T##`) tras condición C1 de la auditoría independiente.

## 13. Evidencia VF-008

- Regla pura `evaluateSaturation` (dominio): pacientes en `WAITING_CARE` con categoría **efectiva** C3; alerta si son al menos 5; como máximo una alerta por ventana móvil de 60 minutos (60 exactos permiten emitir); bajar del umbral y volver a superarlo no reinicia la ventana; evidencia con los pacientes contados.
- `OperationalRules`: tras cada evento **aceptado**, en la misma transacción y en la hora del evento, aplica los escalamientos vigentes (VF-007) y luego evalúa la saturación; persiste la alerta y la audita (`SATURATION_ALERT`). Duplicados, conflictos y rechazos no evalúan (Q28); eventos del mismo minuto se evalúan en secuencia (Q29); un instante anterior a la última alerta es inválido (Q30); un evento tardío se confirma sin evaluar reglas en el pasado y la omisión se audita (Q31, aprobada por el Technical Lead).
- Persistencia: migración `20261217090000_vf008_saturation_alerts` (solo inserción, restricciones estructurales y `at` único); `PrismaSaturationAlertStore` serializa las evaluaciones con `pg_advisory_xact_lock` (verificado: sin el bloqueo, dos transacciones concurrentes chocan; con él, una sola alerta).
- Contraste oficial (motor completo sobre PostgreSQL; expectativas solo comparadas): alertas del día completo idénticas a las oficiales; sin evaluaciones omitidas; reprocesamiento tras reconexión sin alertas nuevas; el mismo motor reproduce EJ1 (con motivo) y EJ5.
- Decisiones: Q3 aprobada por el arquitecto coordinador; Q28–Q30 aprobadas provisionalmente; Q31 aprobada por el Technical Lead (sin relajar Q15, Q26 ni los rechazos de dominio; las fallas de infraestructura no se ocultan).
- Garantías avanzadas de concurrencia y reintentos: VF-011 (§14).

## 14. Evidencia VF-011

- `RetryingUnitOfWork`: ante una falla transitoria la transacción se revirtió y el trabajo completo se repite en una transacción nueva que relee el estado confirmado y vuelve a decidir con el dominio; intentos acotados y error explícito al agotarlos, sin ocultar la falla (Q17, Q32 aprobada).
- `isTransientPersistenceFailure`: conflicto optimista o creación concurrente del episodio, P2034 y SQLSTATE 40001/40P01; formatos de interbloqueo de Prisma verificados contra PostgreSQL 16.
- Orden de bloqueos (Q33 aprobada): con reglas operacionales el evento toma el bloqueo de evaluación antes de la fila del episodio; elimina el interbloqueo evento/escalamiento reproducido en pruebas.
- Pruebas sobre PostgreSQL real con dos clientes y entrelazados forzados: sin reintentos el control optimista impide sobrescribir (Q19); con reintentos ningún efecto se pierde ni se duplica (auditoría y registro únicos); creación concurrente resuelta como rechazo de negocio; interbloqueo real clasificado y recuperado; eventos concurrentes con Q33 sin reintentos; reintentos agotados sin efectos parciales.
- Contraste oficial (local): dos motores re-entregan en paralelo el stream completo y el estado de episodios, eventos procesados, auditoría de negocio y alertas es idéntico al de un motor secuencial. Esta prueba demuestra efecto único bajo re-entrega concurrente; la contención con conflictos se ejerce en las pruebas sintéticas.
- Fuera de alcance: «doble box» del conector y verificación de reconciliación `PENDING_BOX` (asignados a VF-016 según Q34); punto de entrada en vivo y composición en Nest.

## 15. Evidencia VF-010

- Adaptador `HttpBedAssignmentGateway`: un intento HTTP por llamada (`POST /asignar` / `GET /estado`), timeout por `AbortController` en ambos endpoints (O3), mapeo `200→ASSIGNED`, `503→UNAVAILABLE`, abort→`TIMEOUT`, `409/4xx→TRANSPORT_ERROR`.
- Caso de uso `AssignBedUseCase`: política `BED_CONNECTOR_POLICY` (3 s, máx. 2 reintentos), misma `clave` (`bedAssignmentKeyFor`), reintento solo ante `UNAVAILABLE`/`TIMEOUT`, conteo real de intentos (`attempts`, C1), agotamiento o error no reintentable → `PENDING_BOX` (R6) sin mutar el episodio clínico.
- Pruebas: 5 unitarias de política (incluyendo aserción de `attempts === 1` ante 409) y pruebas de integración HTTP deterministas contra `createBedsSimulatorServer` (asignación/idempotencia, CA5 503×2→200 verificado en HTTP real sin ramas condicionales, recuperación post-TIMEOUT, 409 sin doble box, timeout en `GET /estado`).
- Coexistencia `PENDING_BOX` / asignación remota (C3 / Q34): documentada en `docs/integration-contract.md`; sin doble asignación (R5); verificación de concurrencia del conector, caos sembrado y recuperación/reconciliación vía `GET /estado` asignadas a **VF-016**.
- Fuera de alcance: módulo Nest de exposición HTTP; chaos sembrado y concurrencia del conector (VF-016).

## 16. Evidencia VF-013

- `ReplayToCutoffUseCase`: replay del stream hasta un corte o completo con el motor existente (reglas por evento, escalamientos pendientes en el corte, cola en el corte, alertas), en orden de recepción o cronológico; informe con conteos, rechazos, omisiones Q31, escalamientos, cola y alertas (Q35 aprobada).
- Comparación golden: `compareReplay` devuelve diferencias por campo; `goldenCasesFromAcceptanceExamples` construye en tiempo de ejecución, desde el archivo local, los casos de 11:05 (orden relativo con motivo), 12:00 (conteos, rechazos y cola exacta) y día completo (alertas).
- Contraste oficial (local, PostgreSQL real): los tres casos sin diferencias en ambos modos, sin evaluaciones omitidas; dos replays independientes producen informes idénticos.
- La automatización formal CA1–CA5 sobre estos casos corresponde a VF-015.

## 17. Evidencia VF-016

- Suite determinista de caos y resiliencia en `tests/beds/beds-chaos-resilience.integration-spec.ts` (escenarios S1–S8) ejecutada contra instancias reales de `createBedsSimulatorServer` y servidores HTTP de inyección de fallas en loopback, usando únicamente pacientes sintéticos (`PAC-T###`) sin dependencia de PostgreSQL ni `data/official/`.
- Cobertura verificada (CA5, CA6 y asignación operativa Q34):
  - Reproducibilidad por semilla con `503` (`1/5`) y latencias `0–6 s` en modo rápido (`S1`).
  - Recuperación/reconciliación procedimental de `PENDING_BOX` apoyada en `GET /estado` y reintento posterior con la misma clave determinista sin duplicar boxes (`S2`).
  - Coexistencia `PENDING_BOX` / asignación remota tras 3 timeouts con operación en vuelo (C3) y reconciliación posterior al mismo box (`S3`).
  - Concurrencia de conectores (`10` clientes paralelos sobre el mismo paciente en `S4` y ráfaga mixta de `20` pacientes + `10` duplicados en `S5`) verificando invariantes globales de unicidad por paciente y por box en `GET /estado`.
  - Fallas duras de transporte y respuestas hostiles: puerto cerrado (`S6`), `HTTP 500`, JSON truncado, `paciente_id` alterado, esquema inválido y secuencia mixta `503 → TIMEOUT → 200` manteniendo la misma clave en los 3 intentos (`S7`).
  - Volatilidad tras reinicio del simulador y timeout acotado de `GET /estado` contra servidor colgado (`S8`).
- Fuera de alcance (O1/O2): worker automático de reconciliación, persistencia de `PENDING_BOX` en `patient_episodes`, emisión de entradas `BED_ASSIGNMENT_*` en `audit_entries` y wiring Nest global.

## 18. Evidencia VF-012

- `AuditTrailReader` (PostgreSQL y memoria) con filtros por paciente, evento y tipo, en orden de registro; filas validadas contra el contrato `AuditEntry`. Migración `20261217150000_vf012_audit_trail_indexes` (solo índices).
- `AuditTrailQueries`: explicación por paciente (línea de tiempo, escalamiento con evidencia, rechazos, alertas en las que fue contado) y listado de escalamientos, sin recalcular reglas (Q36 aprobada).
- Contraste oficial (local): cada paciente escalado de la cola de 11:05 se explica con su motivo oficial; la bitácora de escalamientos coincide con el estado persistido de cada episodio.

## 19. Evidencia VF-015

- Suite integral `tests/acceptance/official-acceptance.integration-spec.ts`: CA1–CA6 y EJ1–EJ6 sobre el motor completo con PostgreSQL real (esquema aislado por caso), el stream oficial local y, para CA5/CA6, el simulador real con el conector resiliente. Las expectativas solo se comparan (`compareReplay`); los pacientes de CA5/CA6 salen de la cola calculada.
- M2: `parseAcceptanceExamples` rechaza campos desconocidos en todos los niveles, valida `nota` opcional y devuelve una copia normalizada.
- Brecha de R6 (registro de la falla de asignación, Q37) cerrada después en VF-021 (§24).

## 20. Evidencia VF-014

- Puerto `OperationalMetricsSink` (`apps/api/src/application/ports/operational-metrics.port.ts`) con emisión estrictamente libre de PII (sin `paciente_id`, `event_id`, `box` ni claves de idempotencia), documentado en `docs/observability.md`.
- Profundidad de cola y brechas de SLA: `summarizeQueueMetrics` conectado de forma opcional (por defecto `NOOP_METRICS_SINK`) en `GetWaitingQueueUseCase`.
- Eventos, escalamientos por evento y alertas de saturación: emitidos post-commit en `ProcessEmergencyEventUseCase` (sin métricas fantasma ante rollback o reintentos). Nota O1: `EvaluateEscalationsUseCase` no emite `ESCALATIONS_APPLIED`.
- Tasa de `503` y resultados del conector de camas: decorador `ObservableBedAssignmentGateway` + emisión en `AssignBedUseCase` + agregación `rate503` en `InMemoryOperationalMetricsCollector` + salida JSON compatible con Pino en `StructuredLoggerMetricsSink` / `CompositeMetricsSink`.
- Pruebas: 4 suites unitarias + `tests/observability/operational-metrics.integration-spec.ts` (incluye verificación explícita de ausencia de PII y prueba de rollback sin emisión).

## 21. Evidencia VF-017

- Módulo puro de benchmark `apps/api/src/application/replay/replay-benchmark.ts` (`generateSyntheticFullDayStream` determinista sin datos oficiales y `runReplayBenchmark` con warmup, percentiles `min`/`median`/`p95`/`max`/`mean` y `eventsPerSecond`).
- CLI reproducible `apps/api/src/infrastructure/replay/benchmark-replay.cli.ts` expuesto como `npm run benchmark:replay` con soporte `--dataset=synthetic|official`, `--storage=memory|postgres` (esquema aislado `vf_bench_*` con limpieza automática) y salida estrictamente agregada sin payloads ni identificadores de pacientes.
- Suite `tests/performance/replay-benchmark.integration-spec.ts` (memoria + PostgreSQL real aislado) y línea base documentada con cifras reales en [performance-baseline.md](./performance-baseline.md) (~14 ms en memoria / ~4,1–5,3 s en PostgreSQL 16 para un día completo de ~311–341 eventos).

## 22. Evidencia VF-018

- Auditoría integral de seguridad, dependencias, arquitectura hexagonal e higiene registrada en [security-quality-audit.md](./security-quality-audit.md) y [SECURITY.md](../SECURITY.md).
- Protecciones automatizadas en CI (`tests/security/security-quality-audit.integration-spec.ts`): verificación de fronteras ADR-001 (`domain`/`shared` sin NestJS/Prisma; `application` sin NestJS/`@prisma/client`), cero `any`/`@ts-ignore`/`eslint-disable` en producción, y cero secretos, rutas personales, `.env`, `docs/local/` ni payloads `data/official/` en `git ls-files`.
- `npm audit --omit=dev --audit-level=high`: 0 vulnerabilidades en producción; repositorio privado verificado (`isPrivate: true`).
- Pruebas unitarias de `HttpBedAssignmentGateway` (`apps/api/src/infrastructure/beds/http-bed-assignment.gateway.spec.ts`), elevando la cobertura unitaria de `apps/api` por sobre 99 % de líneas.

## 23. Evidencia VF-019

- Alineación integral de documentación de entrada y arquitectura con el comportamiento implementado (`README.md`, `docs/architecture.md`, `docs/development-plan.md`, `docs/README.md`, filas R5/R6 de esta matriz).
- Consolidación del informe factual de gobernanza y uso de IA en [ai-usage.md](./ai-usage.md), manteniendo trazabilidad exacta de roles multi-agente, validaciones y ausencia total de IA en runtime.

## 24. Evidencia VF-021

- R6 completo (Q37): `BedAssignmentRecorder` registra cada ejecución del conector en una transacción posterior a las llamadas HTTP: `BED_ASSIGNMENT_ATTEMPTED` por intento, `BED_ASSIGNMENT_SUCCEEDED`/`BED_ASSIGNMENT_PENDING` con el resultado y el estado por paciente en `bed_assignments` (migración incremental `20261217200000_vf021_bed_assignments`, CHECK de coherencia estado/box/falla).
- Dominio `applyConnectorOutcome` / `reconcilePendingAssignment`: una falla posterior no deshace una asignación confirmada; un pendiente pasa a asignado al reintentar o por reconciliación con `GET /estado` (`ReconcileBedAssignmentsUseCase`).
- Concurrencia optimista por versión (`ConcurrentBedAssignmentModificationError`, transitorio para `RetryingUnitOfWork`).
- Pruebas: unitarias de dominio, aplicación y adaptador; PostgreSQL real (persistencia, versión vencida, convergencia con reintentos, CHECK, reconciliación contra el simulador real, explicación en `AuditTrailQueries`); CA5/CA6 de la aceptación oficial verifican el registro persistente sin regresión.

## 25. Evidencia VF-020

- Runbook reproducible de instalación, demostración técnica en vivo, checklist de defensa (R1–R7 / CA1–CA6 / EJ1–EJ6) y procedimiento de release `v1.0.0` (reservado al Technical Lead) en [release-runbook.md](./release-runbook.md).
- Índice documental completo actualizado en [README.md](./README.md) y [`README.md` raíz](../README.md) incluyendo enlaces a observabilidad, rendimiento, seguridad y runbook; observaciones O1/O2 de VF-019 y nota de ruta de helpers de VF-018 cerradas.
- Higiene de repositorio privado (`isPrivate: true`), cero secretos/rutas personales/payloads oficiales en `git ls-files`, cero `U+FFFD` en documentación y pipeline de calidad en verde.
