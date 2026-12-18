# Contrato de integración — sistema de camas simulado

**Fuente:** `data/official/sistema_camas_simulado.md` (oficial).  
**Estado:** implementar un simulador local que cumpla este contrato; no llamar sistemas clínicos reales.

## Endpoints oficiales

### `POST /asignar`

Request:

```json
{ "paciente_id": "PAC-201", "clave": "una-clave-por-paciente" }
```

Response (éxito):

```json
{ "paciente_id": "PAC-201", "box": "BOX-3" }
```

Comportamiento (oficial):

- Completa en **0–6 segundos**
- Falla con **HTTP 503** aproximadamente **1 de cada 5** llamadas
- Reutilizar la misma `clave` devuelve el **mismo box** y no debe asignar otro

### `GET /estado`

Lista asignaciones. Sirve para afirmar que **no hay dos boxes para la misma persona**.

## Funciones recomendadas del simulador (oficial)

- **Semilla** determinista para la secuencia de fallas/latencia
- **Modo rápido**: esperas divididas por 10 para pruebas automatizadas

## Requisitos del conector (enunciado oficial)

| Regla                     | Valor      |
| ------------------------- | ---------- |
| Espera máxima por intento | 3 segundos |
| Reintentos                | hasta 2    |
| Doble asignación          | prohibida  |

## Clasificación

| Ítem                                                 | Tipo                                                                                                        |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Endpoints, latencia, tasa 503, idempotencia de clave | Oficial                                                                                                     |
| Semilla / modo rápido                                | Recomendación oficial                                                                                       |
| Algoritmo exacto de backoff                          | Decisión técnica VF-010: **sin backoff** entre intentos (reintento inmediato); timeout fijo 3 s por intento |
| Transporte (HTTP in-process vs puerto separado)      | Decisión técnica — simulador intercambiable vía `BedAssignmentGateway`; adaptador HTTP en VF-010            |

## Conector HTTP (`HttpBedAssignmentGateway` + `AssignBedUseCase`, VF-010)

| Regla               | Comportamiento                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Timeout por intento | `BED_CONNECTOR_POLICY.attemptTimeoutMs` (3000 ms); abort ⇒ `TIMEOUT` (no implica que el remoto no haya asignado)          |
| Reintentos          | Hasta `maxRetries` (2) adicionales solo ante `UNAVAILABLE` (503) o `TIMEOUT`; `attempts` informa los intentos ejecutados  |
| Clave               | Siempre `bedAssignmentKeyFor(paciente)`; nunca se cambia entre intentos                                                   |
| Agotamiento         | `AssignBedResult.PENDING_BOX` (R6) con conteo real de intentos; no muta `EpisodeStatus`                                   |
| Conflictos 409      | `TRANSPORT_ERROR` no reintentable (`attempts` refleja los intentos reales, p. ej. 1); protege contra bugs de clave        |
| `GET /estado`       | Consulta con timeout acotado (`listTimeoutMs`, por defecto 3000 ms) para reconciliación y aserción de no doble asignación |

### Coexistencia de `PENDING_BOX` con asignación remota y dueño de la reconciliación (C3)

- Bajo los parámetros oficiales (`0–6 s` de latencia en el simulador y `3 s` de timeout por intento en el conector), abortar el socket del cliente no cancela la operación en vuelo en el simulador. Como el simulador serializa las solicitudes por `(clave, paciente_id)`, un reintento puede esperar el remanente del intento previo más su propia latencia y volver a expirar.
- En consecuencia, `AssignBedUseCase` puede devolver `PENDING_BOX` mientras el simulador termina confirmando la asignación del box en memoria. **No existe doble asignación** (R5 se mantiene: el simulador garantiza a lo sumo un box por paciente), y cualquier intento posterior con la misma `clave` determinista (`bedAssignmentKeyFor`) recupera exactamente el mismo box.
- **Decisión de alcance (C3-b1 / Q34):** `AssignBedUseCase` (VF-010) mantiene el presupuesto estricto de hasta `1 + maxRetries` (3) intentos a `POST /asignar` sin añadir una llamada adicional automática a `GET /estado` al agotar reintentos. Según Q34, VF-011 cubre la concurrencia/consistencia transaccional en PostgreSQL, mientras que la verificación de concurrencia del conector, escenarios de caos sembrado y recuperación/reconciliación de `PENDING_BOX` apoyada en `GET /estado` y reintentos con la misma `clave` determinista pertenecen a **VF-016**.

## Decisiones técnicas propias del simulador (`apps/beds-simulator`, VF-009)

Las siguientes reglas son **decisiones de diseño del simulador local** (no exigencias explícitas del contrato oficial):

| Escenario                                               | Comportamiento del simulador                                                                                                                  | Justificación                                                                                                      |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Capacidad máxima de boxes                               | Sin límite artificial (`BOX-1`, `BOX-2`, …)                                                                                                   | El contrato oficial no establece un número fijo de boxes.                                                          |
| Misma `clave` con otro `paciente_id`                    | Responde `HTTP 409` (`IDEMPOTENCY_KEY_CONFLICT`) sin mutar estado                                                                             | Protege la integridad de la clave de idempotencia ("una clave por paciente").                                      |
| Mismo `paciente_id` con otra `clave`                    | Responde `HTTP 409` (`PATIENT_ALREADY_ASSIGNED`); **nunca** asigna un segundo box                                                             | Protege simultáneamente "sin doble asignación" y detecta fallas de reutilización de clave en el conector.          |
| Solicitudes concurrentes                                | Exclusión mutua ordenada por recurso (`clave` y `paciente_id`, libre de deadlocks); pacientes distintos corren en paralelo                    | Impide doble asignación en carreras simultáneas sin serializar globalmente el servicio.                            |
| Respuesta perdida tras asignación (timeout del cliente) | La asignación exitosa queda confirmada en memoria aunque el cliente cierre el socket; el reintento con la misma `clave` devuelve el mismo box | Modela un backend real donde el trabajo completa tras el timeout HTTP y valida la idempotencia del conector (CA5). |
| Reinicio del simulador                                  | Estado en memoria: `GET /estado` parte vacío (`[]`) y el PRNG reinicia desde `BEDS_SIMULATOR_SEED`                                            | Simulador local liviano sin acoplamiento a PostgreSQL ni persistencia externa.                                     |
