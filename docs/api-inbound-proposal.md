# Adaptadores HTTP inbound del motor (implementados en VF-022)

Este documento registra la superficie HTTP que ahora expone `apps/api`, su mapeo a los casos de uso y las decisiones de contrato. Reemplaza a la propuesta previa que estaba pendiente de autorización.

## 1. Superficie HTTP vigente

Documentada en OpenAPI 3 (Swagger UI en `GET /docs`). Los controladores viven en `apps/api/src/adapters/inbound/http/` y solo traducen HTTP ↔ casos de uso; no contienen lógica de dominio.

| Método y ruta                    | Caso de uso (vía `EmergencyEngine`)          | Códigos HTTP                                                                                |
| -------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `GET /api/health`                | Comprobación `SELECT 1` contra PostgreSQL    | `200` (`ok`/`degraded`)                                                                     |
| `POST /api/events`               | `ProcessEmergencyEventUseCase.processRecord` | `201` ACCEPTED, `200` DUPLICATE, `409` CONFLICT, `422` REJECTED_STRUCTURAL / REJECTED_STATE |
| `GET /api/queue?at=`             | `GetWaitingQueueUseCase`                     | `200`; `400` formato inválido; `422` fecha inexistente                                      |
| `POST /api/escalations/evaluate` | `EvaluateEscalationsUseCase`                 | `200` (idempotente por instante)                                                            |
| `POST /api/beds/assign`          | `AssignBedUseCase` + `BedAssignmentRecorder` | `200` ASSIGNED, `202` PENDING_BOX, `400` cuerpo inválido                                    |
| `GET /api/alerts/saturation`     | Lectura de `saturation_alerts`               | `200`                                                                                       |
| `GET /api/audit`                 | `AuditTrailQueries` / `AuditTrailReader`     | `200`; `400` filtro inválido                                                                |

Errores de dominio (`DomainError`) responden `422` con `code` estable (`INVALID_TRANSITION`, `INVALID_TIMESTAMP`, etc.). Las fallas inesperadas responden `500` sin filtrar detalles internos.

Superficie del simulador de camas (sin cambios de contrato): `POST /asignar`, `GET /estado`, `GET /health` en `apps/beds-simulator`.

## 2. Decisiones de contrato

- **Idempotencia de eventos:** por `event_id`. El mismo contenido responde `DUPLICATE` sin efectos; contenido distinto responde `CONFLICT`.
- **Horas clínicas:** `YYYY-MM-DDTHH:mm`, sin zona horaria (`ClinicalTime`). Un formato incorrecto es `400`; una fecha inexistente, `422`.
- **Reloj:** `GET /api/queue` sin `at` usa el reloj del servidor. Como el dataset oficial usa `2026-12-16` y la demo sintética usa `2030-05-10`, se recomienda siempre pasar `at`.
- **Tiempo de espera:** se mide desde el triage. Escalamiento: espera estrictamente mayor al doble del objetivo (`C4` → `C3` a partir de 240 min con objetivo 120 min).
- **Asignación de box:** clave determinista `asignacion-<paciente_id>`; hasta 3 intentos con timeout de 3 s; al agotarlos, `PENDING_BOX` con el paciente conservando su lugar en cola.
- **Filtros de auditoría:** `patient_id`, `event_id`, `kind` (lista cerrada `AUDIT_ENTRY_KINDS`) y `limit` (1–500, por defecto 100).
- **Fuente de tiempos objetivo:** `TARGET_TIMES_FILE` si se define; si no, `data/official/tiempos_objetivo.json` cuando existe; si no, valores de ejemplo del desafío con advertencia en el log.

## 3. Limitaciones declaradas

1. `POST /api/beds/assign` no verifica que el paciente esté en `WAITING_CARE`; un paciente inexistente o ya dado de alta igual dispara el intento de asignación.
2. No se expuso `GET /api/metrics` ni el endpoint por paciente `GET /api/audit/patients/:patientId` que figuraba en la propuesta original; la auditoría por paciente se obtiene con `GET /api/audit?patient_id=`.
3. No hay autenticación ni rate limiting. Para una demo pública habría que agregar límite de tamaño de payload y limitación de tasa, y usar solo datos ficticios.
4. No hay planificador automático de reconciliación de asignaciones; se invoca explícitamente.
5. Las entradas de bitácora de asignación de box usan el reloj del servidor, no la hora clínica de los eventos.

## 4. Verificación

- Pruebas unitarias de la fachada (`emergency-engine.spec.ts`) y del filtro de errores (422 para `DomainError`).
- Prueba de integración HTTP (`tests/engine/engine-http.integration-spec.ts`): Nest completo, PostgreSQL 16 en esquema aislado y simulador de camas real en loopback. Cubre cada endpoint, los códigos de respuesta y la documentación OpenAPI.
- Colección Postman: `docs/postman/VitalFlow.postman_collection.json` (carpeta _Motor de operaciones_).
