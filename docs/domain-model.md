# Modelo de dominio y contratos (VF-002)

Estado: **implementado en VF-002** (modelo, contratos e invariantes). Los motores que lo usan
(ingestión, idempotencia persistente, cola, escalamiento, alertas, camas) se implementan en VF-003+.
Decisiones de fondo: [ADR-005](./decisions/ADR-005-domain-model-and-time.md) (aceptado, incluye Q8–Q12). Son interpretaciones para el alcance del desafío, no reglas clínicas universales.

## 1. Capas y ubicación

| Pieza                                      | Ubicación                            | Depende de                           |
| ------------------------------------------ | ------------------------------------ | ------------------------------------ |
| Contratos de borde (formas oficiales)      | `packages/shared/src/contracts/`     | nada (TypeScript puro)               |
| Value objects, entidad, políticas, errores | `apps/api/src/domain/`               | `@vitalflow/shared` (solo contratos) |
| Puertos (interfaces)                       | `apps/api/src/application/ports/`    | dominio                              |
| Reloj manual (pruebas / replay)            | `apps/api/src/infrastructure/clock/` | puerto `Clock`                       |

El dominio no importa NestJS, Prisma, HTTP ni la hora del sistema (verificado por inspección: sin
`@nestjs`, `@prisma`, `Date.now()` ni `new Date()` en `domain/`).

## 2. Contratos de borde (`@vitalflow/shared`)

Los nombres de campo oficiales se conservan sin traducir. Los parsers **no lanzan**: devuelven
`ParseResult<T>` con todos los problemas (`ParseIssue { code, field, message }`).

| Contrato                    | Tipo(s)                                                                                                | Parser                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `eventos.jsonl`             | `EmergencyEventRecord` (unión discriminada por `tipo`)                                                 | `parseEmergencyEvent`, `parseEmergencyEventLine`                             |
| `tiempos_objetivo.json`     | `TargetTimesConfig`                                                                                    | `parseTargetTimesConfig`                                                     |
| `sistema_camas_simulado.md` | `AssignBedRequest`, `AssignBedResponse`, `BedsStatusResponse`, `BEDS_CONTRACT`, `BED_CONNECTOR_POLICY` | `parseAssignBedRequest`, `parseAssignBedResponse`, `parseBedsStatusResponse` |
| `ejemplos_aceptacion.json`  | `AcceptanceExamples`, `ExpectedQueueItem`                                                              | `parseAcceptanceExamples`                                                    |

Política de validación de eventos (estricta): campos obligatorios por tipo; `categoria` entero 1–5;
`fecha_hora` `YYYY-MM-DDTHH:mm` con fecha de calendario válida; identificadores de texto sin
espacios (máx. 64); campos desconocidos (`UNKNOWN_FIELD`) o impropios del tipo
(`FIELD_NOT_ALLOWED`, p. ej. `categoria` en una `llegada`) se rechazan.

`canonicalizeEmergencyEvent` produce una forma canónica (orden de campos fijo) usada como huella
de idempotencia.

## 3. Conceptos del dominio

| Concepto                         | Representación                                            | Motivo                                                        |
| -------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------- |
| Evento de urgencia               | Tipo `EmergencyEvent` (unión) + `toEmergencyEvent`        | Hecho inmutable; no requiere identidad propia más allá del id |
| Paciente / episodio              | Entidad raíz `PatientEpisode`                             | Tiene ciclo de vida e invariantes                             |
| Categoría de triage              | Value object `TriageCategory`                             | Comparación de urgencia y paso de escalamiento                |
| Instante                         | Value object `ClinicalTime`                               | Aritmética de minutos sin zona horaria                        |
| `event_id`, `paciente_id`, `box` | Tipos _branded_ `EventId`, `PatientId`, `BoxId`           | Evitan mezclar identificadores sin costo en runtime           |
| Estado del episodio              | Enumeración `EpisodeStatus` + tabla de transiciones       | Máquina de estados declarativa y exhaustivamente probada      |
| Tiempo objetivo                  | Política `TargetTimePolicy`                               | Única lectura de `tiempos_objetivo.json`                      |
| Categoría original/efectiva      | Getters de `PatientEpisode`                               | La efectiva deriva del escalamiento; la original es inmutable |
| Escalamiento                     | Tipo `EscalationRecord` (evidencia)                       | Explicabilidad: qué, cuándo, espera, umbral, regla, motivo    |
| Estado de integración de box     | Enumeración `BedAssignmentStatus` + `bedAssignmentKeyFor` | Separado del estado clínico                                   |
| Cambio de estado                 | Tipo `StateTransition`                                    | Registro de cada transición aceptada (auditoría)              |
| Errores de dominio               | `DomainError` + subclases con `code` estable              | Rechazos tipados y medibles                                   |

No se modelaron como entidades: alerta de saturación, cola ni auditoría (son proyecciones o
registros que llegan con VF-006/008/012; aquí solo se fija el contrato `AuditEntry`).

## 4. Máquina de estados del episodio

```mermaid
stateDiagram-v2
  [*] --> AWAITING_TRIAGE: llegada
  AWAITING_TRIAGE --> WAITING_CARE: triage (categoria 1-5)
  WAITING_CARE --> IN_CARE: inicio_atencion (box)
  IN_CARE --> DISCHARGED: alta
  IN_CARE --> HOSPITALIZED: hospitalizacion
  DISCHARGED --> [*]
  HOSPITALIZED --> [*]

  note right of WAITING_CARE
    Único estado que cuenta para cola,
    tiempo objetivo, escalamiento y saturación
  end note
```

Toda combinación estado × evento fuera del diagrama es **inválida** (25 de 30 combinaciones,
probadas una a una) y se rechaza sin efectos: un evento rechazado no muta el episodio.

Estado de integración (independiente):

```mermaid
stateDiagram-v2
  [*] --> NOT_REQUESTED
  NOT_REQUESTED --> IN_PROGRESS: solicitud POST /asignar
  IN_PROGRESS --> ASSIGNED: box confirmado
  IN_PROGRESS --> PENDING_BOX: intentos agotados
  PENDING_BOX --> IN_PROGRESS: nuevo intento (misma clave)
```

El diagrama de integración es el **objetivo** para VF-010; en VF-002 solo existen los valores y la
clave idempotente. Asignar un box no equivale a iniciar atención: eso lo informa `inicio_atencion`.

## 5. Invariantes

| Invariante                                                                                                         | Dónde se protege                                  | Estado                          |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- | ------------------------------- |
| Solo transiciones de la tabla; rechazo sin efectos                                                                 | `PatientEpisode` (dominio)                        | Implementado                    |
| Solo `llegada` abre un episodio                                                                                    | `PatientEpisode.start`                            | Implementado                    |
| `fecha_hora` no retrocede dentro de un episodio (igualdad permitida)                                               | `PatientEpisode.apply`                            | Implementado                    |
| Categoría original inmutable; efectiva = escalada ?? original                                                      | `PatientEpisode`                                  | Implementado                    |
| Escalamiento: una vez, un paso, desde la original, solo en `WAITING_CARE`, evidencia consistente y espera > umbral | `recordEscalation`                                | Implementado                    |
| Espera = triage → inicio de atención (o → `now` si espera); nunca negativa                                         | `waitingMinutesAt`                                | Implementado                    |
| Objetivo excedido solo si espera **>** objetivo                                                                    | `TargetTimePolicy`                                | Implementado                    |
| Instantánea persistida coherente con su estado                                                                     | `PatientEpisode.restore`                          | Implementado                    |
| Clave de asignación estable por paciente                                                                           | `bedAssignmentKeyFor`                             | Implementado                    |
| `event_id` único y persistente; duplicado ≠ conflicto                                                              | `ProcessedEventStore` + `classifyRepeatedEvent`   | Implementado (adaptador VF-004) |
| Evento, episodio y auditoría se confirman juntos                                                                   | `UnitOfWork`                                      | Contrato (VF-003/011)           |
| Sin dos boxes para el mismo paciente                                                                               | Conector + simulador                              | Pendiente (VF-009/010)          |
| Inicio de atención no anterior a un escalamiento registrado (Q26)                                                  | `PatientEpisode.apply` + `restore`                | Implementado (VF-007)           |
| Cuándo escalar (C3–C5, > 2× objetivo)                                                                              | `EscalationPolicy` + `EvaluateEscalationsUseCase` | Implementado (VF-007)           |
| Orden de cola y desempate (Q5)                                                                                     | `buildWaitingQueue`                               | Implementado (VF-006)           |
| A lo más una alerta de saturación por ventana de 60 min                                                            | `evaluateSaturation` + bloqueo de evaluación      | Implementado (VF-008)           |

**No** se impone exclusividad de box sobre los eventos `inicio_atencion`: el flujo oficial reutiliza
boxes cuyo ocupante anterior no tiene alta registrada, por lo que esa regla rechazaría eventos que
la aceptación oficial considera válidos (ver preguntas abiertas Q11).

## 6. Taxonomía de rechazo (R1)

| Clase        | Detecta                           | Códigos                                                                                                                 |
| ------------ | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Estructural  | Parsers de `@vitalflow/shared`    | `INVALID_JSON`, `NOT_AN_OBJECT`, `MISSING_FIELD`, `INVALID_TYPE`, `INVALID_VALUE`, `UNKNOWN_FIELD`, `FIELD_NOT_ALLOWED` |
| De estado    | `PatientEpisode`                  | `INVALID_TRANSITION`, `TEMPORAL_REGRESSION`                                                                             |
| Idempotencia | `classifyRepeatedEvent` + almacén | `DUPLICATE` (se ignora, no es rechazo), `CONFLICT` (se rechaza)                                                         |
| Programación | Uso incorrecto del modelo         | `PATIENT_MISMATCH`, `INVALID_EPISODE_SNAPSHOT`, `INVALID_DURATION`                                                      |

Verificación local contra los archivos oficiales (no versionada): los 311 eventos cumplen el
contrato estricto y los cuatro rechazos esperados son estructuralmente válidos; su causa es de
ciclo de vida (`INVALID_TRANSITION`), lo que confirma la separación estructura/estado.

## 7. Puertos y límites transaccionales

```mermaid
flowchart LR
  subgraph tx [Transacción por evento - UnitOfWork]
    PE[ProcessedEventStore\ninsertIfAbsent] --> EP[PatientEpisodeRepository\nfind / save]
    EP --> AU[AuditLog\nappend]
  end
  UC[Caso de uso VF-003] --> tx
  UC -. fuera de la transacción .-> GW[BedAssignmentGateway\nun intento por llamada]
  UC --> CL[Clock]
```

| Puerto                     | Consumidor | Notas                                                                           |
| -------------------------- | ---------- | ------------------------------------------------------------------------------- |
| `Clock`                    | VF-003+    | `ManualClock` implementado; reloj de sistema con zona horaria pendiente         |
| `ProcessedEventStore`      | VF-004     | `insertIfAbsent` sobre restricción única en BD; registra aceptados y rechazados |
| `PatientEpisodeRepository` | VF-005     | `PrismaPatientEpisodeRepository`: `toSnapshot` / `restore`, versión optimista   |
| `AuditLog`                 | VF-012     | `AuditEntry` con motivo en español, sin payloads ni PII                         |
| `UnitOfWork`               | VF-003/011 | Nunca envuelve llamadas HTTP                                                    |
| `BedAssignmentGateway`     | VF-010     | Un intento por llamada; `TIMEOUT` no implica que no se asignó                   |

## 8. Estrategia de idempotencia

> **Estado:** el flujo 1–4 está implementado en VF-003 (`ProcessEmergencyEventUseCase`) sobre adaptadores **en memoria**. El punto 5 está implementado en VF-004 por `PrismaProcessedEventStore` sobre la tabla `processed_events` (clave primaria en `event_id`, `INSERT ... ON CONFLICT DO NOTHING`). Desde VF-005 el motor lo usa a través de `PrismaUnitOfWork`, junto con el repositorio de episodios y la auditoría mínima en la misma transacción (Q18 resuelta).
>
> **Persistencia (VF-004):** cada columna deriva de `ProcessedEventEntry` (`event_id`, `patient_id`, `occurred_at`, `fingerprint`, `outcome`, `rejection_code`). `occurred_at` es `TIMESTAMP(0) WITHOUT TIME ZONE` con la hora de pared de `ClinicalTime`, sin desplazamiento por zona horaria; un `CHECK` exige precisión de minuto. Los rechazos estructurales no se indexan; los rechazos por estado sí (Q16).

1. Parsear la línea → si falla, rechazo estructural (sin `event_id` confiable: se informa, no se indexa).
2. Calcular huella canónica.
3. En una transacción: `insertIfAbsent(event_id, huella, resultado)`.
   - `ALREADY_EXISTS` + misma huella → `DUPLICATE`: sin efectos de negocio; se cuenta y audita.
   - `ALREADY_EXISTS` + huella distinta → `CONFLICT`: se rechaza; el primero prevalece.
4. Aplicar el evento al episodio; aceptado o rechazado, el resultado queda registrado con el id, de
   modo que un reenvío posterior (incluso tras reinicio) se clasifica como duplicado.
5. La unicidad la garantiza la base de datos, no la memoria; una carrera concurrente devuelve
   `ALREADY_EXISTS` a uno de los dos procesos.

## 9. Cola de espera (VF-006)

Proyección de solo lectura (`domain/queue/waiting-queue.ts`), no una entidad persistida.

| Aspecto            | Regla                                                                                                                                                                  |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inclusión          | Solo `WAITING_CARE` (con triage). Sin triage, en atención y cerrados quedan fuera                                                                                      |
| Orden (Q5)         | Categoría efectiva ↑ → espera desde el triage ↓ → llegada ↑ → `paciente_id` ↑ (unidades de código)                                                                     |
| Categoría efectiva | `PatientEpisode.effectiveCategory`: escalada si hay evidencia registrada; la decide y persiste `EvaluateEscalationsUseCase` (VF-007); la cola no decide escalamientos  |
| Espera             | `PatientEpisode.waitingMinutesAt(now)`; un único `now` por cola; se rechaza `now` anterior al triage o a un escalamiento ya registrado (`escalation.escalatedAt`, Q24) |
| SLA                | Objetivo de la categoría **original** vía `TargetTimePolicy` (Q22); igualar no excede; `breachMinutes` = espera − objetivo                                             |
| Explicación        | `placedBy` (criterio respecto de la entrada anterior) y `reasons` en español                                                                                           |
| Contrato externo   | `toExternalQueueItem` → `paciente_id`, `categoria_efectiva`, `escalada` (forma de `ejemplos_aceptacion.json`); el resto es interno                                     |

## 10. Escalamiento (VF-007)

Política pura `domain/policies/escalation-policy.ts`; la aplica `EvaluateEscalationsUseCase`.

| Aspecto                  | Regla                                                                                                                               |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Elegibilidad             | `WAITING_CARE`, sin escalamiento previo, categoría **original** C3, C4 o C5 (C1 y C2 nunca escalan)                                 |
| Umbral                   | Espera desde el triage **estrictamente** mayor a 2 × objetivo de la categoría original (`tiempos_objetivo.json`); igualar no escala |
| Resultado                | Un nivel más urgente, una vez por episodio; `recordEscalation` vuelve a validar las invariantes                                     |
| Momento                  | Instante de evaluación (`Clock.now()`, una lectura por evaluación); la espera registrada es la de ese instante (Q25)                |
| Evidencia                | Categoría original y nueva, instante, espera, umbral, regla `ESPERA_MAYOR_AL_DOBLE_DEL_OBJETIVO` y motivo                           |
| Motivo                   | `escalada de C4 a C3: espera N min > 2 x T min` con los valores reales                                                              |
| Persistencia             | Episodio y auditoría `CATEGORY_ESCALATED` en la misma unidad de trabajo; versión optimista ante concurrencia (Q19, Q27)             |
| Instante inválido        | Anterior al triage de un paciente en espera: `InvalidDurationError` (coherente con Q24)                                             |
| Atención posterior (Q26) | Un `inicio_atencion` anterior a `escalatedAt` se rechaza (`TEMPORAL_REGRESSION`) sin efectos; igual es válido                       |

## 11. Saturación (VF-008)

Regla pura `domain/alerts/saturation-policy.ts`; la aplica `OperationalRules` tras cada evento aceptado.

| Aspecto           | Regla                                                                                                                                                 |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Conteo            | `WAITING_CARE` con categoría **efectiva** C3 (escalamientos registrados incluidos)                                                                    |
| Disparo           | Por nivel: conteo ≥ `SATURATION_THRESHOLD` (5)                                                                                                        |
| Enfriamiento      | `SATURATION_COOLDOWN_MINUTES` (60) desde la última alerta, ventana móvil inclusiva; bajar y volver a subir no la reinicia (Q3)                        |
| Momento           | Hora del evento aceptado, después de aplicar los escalamientos vigentes en esa hora (Q3, Q28, Q29)                                                    |
| Instante inválido | Anterior a la última alerta, a un triage o a un escalamiento en espera: `InvalidDurationError` (Q24, Q30); en la ingestión se omite y se audita (Q31) |
| Evidencia         | Hora, categoría, conteo, umbral, enfriamiento, pacientes contados (orden por unidades de código) y motivo                                             |

## 12. Hallazgos del dataset relevantes para el modelo

| Hallazgo                                                                                                          | Consecuencia en el modelo                            |
| ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| 9 duplicados, todos idénticos; 0 `event_id` con contenido distinto                                                | `CONFLICT` se modela, pero el dataset no lo ejercita |
| 0 inversiones de `fecha_hora` en el archivo                                                                       | Los "fuera de orden" del LEEME son de ciclo de vida  |
| Rechazos esperados: alta sin llegada, inicio sin triage, triage sin llegada, segunda llegada con episodio abierto | Cubiertos por la tabla de transiciones               |
| Ningún paciente reingresa tras alta/hospitalización                                                               | Un episodio por paciente es suficiente (ADR-005)     |
| Boxes reutilizados sin alta del ocupante anterior                                                                 | No se valida exclusividad de box en eventos          |
| Último evento a las 18:37 (LEEME dice "06:00 a 18:00")                                                            | Sin impacto en el modelo; documentado                |
