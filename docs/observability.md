# Observabilidad y métricas operacionales (VF-014)

VitalFlow emite **métricas operacionales estructuradas y libres de PII** a través de un puerto hexagonal de aplicación (`OperationalMetricsSink`), desacoplado de NestJS, Prisma y cualquier servicio cloud propietario.

## Política estricta libre de PII

Ninguna métrica emitida incluye:

- `paciente_id`, RUT, nombres, ni texto libre de razones con identificadores de pacientes;
- `event_id`, `box` ni claves de idempotencia del conector de camas;
- payloads crudos de eventos o respuestas externas.

Las pruebas unitarias y de integración afirman explícitamente que la serialización JSON de los eventos emitidos y de los logs estructurados no contiene identificadores de pacientes (`PAC-`), eventos (`EV-`) ni boxes (`BOX-`).

## Catálogo de métricas

| Métrica (`metric`)         | Emisor                                               | Campos                                                                                                                                                                                  | Significado operacional                                                      |
| -------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `QUEUE_DEPTH`              | `GetWaitingQueueUseCase` vía `summarizeQueueMetrics` | `evaluatedAt`, `totalWaiting`, `byCategory` (`C1..C5` efectiva), `escalatedCount`, `slaBreachCount`, `slaBreachByCategory` (`C1..C5` original), `maxWaitingMinutes`, `maxBreachMinutes` | Profundidad actual de cola, pacientes escalados e incumplimientos de SLA     |
| `SATURATION_ALERT_EMITTED` | `ProcessEmergencyEventUseCase` (post-commit)         | `at`, `waitingC3Count`                                                                                                                                                                  | Alerta de saturación confirmada en persistencia                              |
| `ESCALATIONS_APPLIED`      | `ProcessEmergencyEventUseCase` (post-commit)         | `at`, `count`                                                                                                                                                                           | Cantidad de escalamientos aplicados y confirmados por un evento              |
| `EVENT_PROCESSED`          | `ProcessEmergencyEventUseCase` (post-commit)         | `outcome` (`ACCEPTED`, `DUPLICATE`, `CONFLICT`, `REJECTED_STATE`, `REJECTED_STRUCTURAL`)                                                                                                | Distribución de resultados de ingestión                                      |
| `BED_CONNECTOR_ATTEMPT`    | `ObservableBedAssignmentGateway`                     | `outcome` (`ASSIGNED`, `UNAVAILABLE_503`, `TIMEOUT`, `TRANSPORT_ERROR`), `httpStatus`, `durationMs`                                                                                     | Latencia y tasa de fallas `503` por intento HTTP hacia el simulador de camas |
| `BED_CONNECTOR_RESULT`     | `AssignBedUseCase`                                   | `outcome` (`ASSIGNED`, `PENDING_BOX`), `attempts`                                                                                                                                       | Resultado final del conector tras política de reintentos                     |

## Garantías de consistencia y resiliencia

1. **Sin métricas fantasma en rollbacks:** `ProcessEmergencyEventUseCase` emite `EVENT_PROCESSED`, `ESCALATIONS_APPLIED` y `SATURATION_ALERT_EMITTED` exclusivamente **después** de que `UnitOfWork.run(...)` confirma. Si una transacción se revierte o reintenta (`RetryingUnitOfWork`), no se contabilizan efectos duplicados ni fantasma.
2. **Aislamiento de fallas:** `emitMetricSafely` y `CompositeMetricsSink` atrapan cualquier excepción del destino de telemetría para que la observabilidad nunca interrumpa un flujo clínico.
3. **Agregación y salida estructurada:**
   - `InMemoryOperationalMetricsCollector` calcula `snapshot()` con `rate503` (`unavailable503Attempts / totalAttempts`, `0` si `totalAttempts === 0`), `averageAttemptDurationMs`, `latestQueueDepth`, alertas totales y distribución de eventos.
   - `StructuredLoggerMetricsSink` escribe objetos JSON `{ event: 'vitalflow.metric', metric, ... }` directamente compatibles con Pino / `nestjs-pino`.
