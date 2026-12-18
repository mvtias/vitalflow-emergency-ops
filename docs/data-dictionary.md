# Diccionario de datos

Derivado de artefactos oficiales en `data/official/`. Los significados de campo son oficiales; el mapeo de almacenamiento es decisión de implementación.

## Registro de evento (`eventos.jsonl`)

| Campo         | Obligatorio          | Tipos / notas                                                             |
| ------------- | -------------------- | ------------------------------------------------------------------------- |
| `event_id`    | sí                   | Id string (p. ej. `EV-####`). Clave de idempotencia de ingestión.         |
| `paciente_id` | sí                   | Código ficticio de paciente (`PAC-###`).                                  |
| `tipo`        | sí                   | `llegada` \| `triage` \| `inicio_atencion` \| `alta` \| `hospitalizacion` |
| `fecha_hora`  | sí                   | Tiempo local ficticio `YYYY-MM-DDTHH:mm` (fecha de calendario válida)     |
| `categoria`   | solo triage          | Entero 1–5                                                                |
| `box`         | solo inicio_atencion | Id de box (p. ej. `BOX-2`)                                                |

Reglas de validación del contrato (`parseEmergencyEvent`, VF-002): identificadores de texto sin espacios y de hasta 64 caracteres (límite defensivo propio); `categoria` solo en `triage` y `box` solo en `inicio_atencion`; cualquier otro campo se rechaza. Ver [domain-model.md](./domain-model.md).

## Tiempos objetivo (`tiempos_objetivo.json`)

| Categoría | Minutos máximos (triage → inicio) |
| --------- | --------------------------------- |
| C1        | 0                                 |
| C2        | 10                                |
| C3        | 60                                |
| C4        | 120                               |
| C5        | 240                               |

La unidad es minutos; son valores de ejemplo del desafío, no norma clínica.

## Ítem de cola (forma de aceptación)

| Campo                | Significado                              |
| -------------------- | ---------------------------------------- |
| `paciente_id`        | Paciente en espera                       |
| `categoria_efectiva` | Categoría tras reglas de escalamiento    |
| `escalada`           | Si se aplicó escalamiento                |
| `motivo`             | Motivo opcional legible del escalamiento |

## Solicitud / respuesta de asignación de camas

| Dirección               | Campos                                                                                          |
| ----------------------- | ----------------------------------------------------------------------------------------------- |
| Request `POST /asignar` | `paciente_id`, `clave` (estable por paciente: `asignacion-<paciente_id>`, hasta 128 caracteres) |
| Response                | `paciente_id`, `box`                                                                            |
| `GET /estado`           | Lista de `{ paciente_id, box }` (forma elegida en ADR-005)                                      |

## Clasificación

| Tipo                      | Fuente                                                       |
| ------------------------- | ------------------------------------------------------------ |
| Requisito oficial         | Campos y enums anteriores                                    |
| Interpretación técnica    | Cómo mapear columnas Prisma; si `fecha_hora` se guarda naive |
| Decisión técnica (VF-002) | Taxonomía de rechazo: estructural / estado / idempotencia    |
