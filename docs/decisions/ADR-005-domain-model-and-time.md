# ADR-005 — Modelo de dominio: episodio por paciente, contratos estrictos y tiempo local sin zona

## Estado

**Aceptado** (VF-002), 2026-12-16.

- Propuesto por Claude Code en el commit `08ec2e3`.
- Auditoría independiente de Cursor: GO CONDICIONADO, sin correcciones obligatorias de código; la condición era aceptar Q8–Q12.
- Aceptado por el Technical Lead (responsable humano) junto con las decisiones Q8–Q12 de la sección siguiente.

**Alcance:** estas decisiones son interpretaciones técnicas para el Problema 5 del desafío, con datos ficticios. **No son reglas clínicas universales** ni una validación asistencial.

## Contexto

VF-002 debe fijar el modelo que usarán la ingestión, la idempotencia, la máquina de estados, la cola,
el escalamiento, las alertas y la integración de camas. Los archivos oficiales definen formas de
datos, pero no la identidad del episodio, el tratamiento horario ni la forma de `GET /estado`.

## Problema

1. ¿Cuál es la identidad del agregado: paciente o episodio?
2. ¿Cómo representar `fecha_hora` (`YYYY-MM-DDTHH:mm`, sin zona) sin errores por zona horaria?
3. ¿Qué tan estricta es la validación de borde?
4. ¿Cómo separar estado clínico y estado de integración con camas?
5. ¿Qué forma tiene la respuesta de `GET /estado`, no especificada en el contrato?

## Alternativas evaluadas

| Tema                                | Alternativas                                                                                  |
| ----------------------------------- | --------------------------------------------------------------------------------------------- |
| Identidad                           | (a) un episodio por `paciente_id`; (b) episodios múltiples con id propio                      |
| Tiempo                              | (a) `Date` con zona del proceso; (b) librería de fechas; (c) minutos en línea de tiempo naive |
| Validación                          | (a) tolerante (ignorar campos extra); (b) estricta                                            |
| Estados                             | (a) un único estado que mezcla clínica e integración; (b) dos estados separados               |
| Librería de validación de contratos | (a) zod/ajv; (b) `class-validator` en `shared`; (c) validadores propios sin dependencias      |

## Decisión

1. **Un episodio por paciente**: la raíz de agregado `PatientEpisode` se identifica por `paciente_id`.
   Una `llegada` sobre un episodio abierto o cerrado se rechaza.
2. **`ClinicalTime`**: minutos sobre una línea de tiempo naive (aritmética UTC sin desplazamientos);
   se serializa en el formato oficial. El dominio recibe "ahora" como parámetro; los casos de uso lo
   obtienen del puerto `Clock`.
3. **Validación estricta** en el borde: campos desconocidos o impropios del tipo se rechazan.
4. **Estados separados**: `EpisodeStatus` (clínico-operacional) y `BedAssignmentStatus`
   (integración). Asignar box no inicia la atención.
5. **`GET /estado`** devuelve una lista de `{ paciente_id, box }` (la única forma oficial de asignación).
6. **Validadores propios** sin dependencias en `@vitalflow/shared`.
7. **Clave de idempotencia de camas** derivada del paciente: `asignacion-<paciente_id>`.

## Decisiones de interpretación aceptadas (Q8–Q12)

| ID  | Decisión aceptada                                                                                                                                     | Evidencia en el dataset oficial                        | Riesgo / limitación                                                                                                          |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| Q8  | Un episodio por paciente; una nueva `llegada` sobre un episodio abierto o cerrado se rechaza.                                                         | No hay reingresos tras alta u hospitalización.         | Un reingreso real quedaría rechazado. Soportarlo exige una identidad de episodio propia.                                     |
| Q9  | Un segundo `triage` se rechaza (`INVALID_TRANSITION`).                                                                                                | No hay re-triage.                                      | Una reclasificación legítima no se puede representar.                                                                        |
| Q10 | `alta` y `hospitalizacion` exigen un `inicio_atencion` previo.                                                                                        | No hay altas ni hospitalizaciones desde la espera.     | Es más estricto que el enunciado (que solo exige rechazar el alta antes del triage). Un abandono sin atención se rechazaría. |
| Q11 | Los eventos `inicio_atencion` pueden reutilizar un box. "Sin doble asignación" se aplica al conector y al simulador de camas, no al flujo de eventos. | Hay boxes reutilizados sin alta del ocupante anterior. | El flujo de eventos no detecta ocupación real de boxes; no se debe presentar como control de ocupación.                      |
| Q12 | `GET /estado` devuelve una lista de `{ paciente_id, box }`.                                                                                           | El contrato oficial no define la forma.                | Es una convención propia; cambiarla afecta a `@vitalflow/shared` y al simulador.                                             |

También se aceptan explícitamente la validación estricta de contratos operacionales (eventos y camas), `ClinicalTime` y el puerto `Clock`.

**Excepción diferida:** el parser de ejemplos de aceptación (`parseAcceptanceExamples`) es menos estricto que los parsers operacionales: no rechaza campos desconocidos y devuelve la entrada original. Se acepta diferirlo a VF-015 (hallazgo M2 de la auditoría), porque solo carga un archivo de pruebas controlado.

## Justificación

- El dataset oficial no contiene reingresos tras alta u hospitalización: (b) agregaría identidad y
  reglas no exigidas (YAGNI). Si aparecieran, la migración es localizada (ver revisión).
- Con (c) las esperas no dependen de `TZ` ni de cambios de horario; el formato oficial no trae zona.
- La validación estricta evita aceptar silenciosamente datos fuera de contrato y hace explícitos los
  rechazos estructurales; los 311 eventos oficiales la cumplen (verificado en local).
- Separar estados permite que una falla del sistema de camas deje al paciente en cola (R6) sin
  corromper su estado clínico.
- Validadores propios: `shared` queda sin dependencias y usable por simulador, API y pruebas; los
  contratos son pequeños y estables.
- Una clave determinista por paciente sobrevive a reintentos, timeouts con respuesta perdida y
  reinicios, cumpliendo "una clave por paciente" del contrato.

## Ventajas

- Invariantes centralizadas y probadas (100 % de cobertura del dominio).
- Dominio libre de framework, de reloj del sistema y de zona horaria.
- Taxonomía de rechazo clara: estructura / estado / idempotencia.

## Desventajas

- Validadores manuales requieren mantenimiento si el contrato crece.
- Un episodio por paciente no soporta reingresos.
- `ClinicalTime` no modela zonas; integrar un reloj real exigirá convertir a hora local del servicio.

## Consecuencias

- VF-003/004/005 componen: parsear → huella → `insertIfAbsent` → `toEmergencyEvent` → `start`/`apply`.
- VF-007 decide cuándo escalar y entrega un `EscalationRecord`; el episodio valida su coherencia.
- VF-009 y VF-010 comparten `BEDS_CONTRACT` y `BED_CONNECTOR_POLICY` (sin números mágicos).

## Riesgos

- Interpretación de reingreso (Q8), re-triage (Q9) y alta sin atención (Q10) no confirmadas por los
  organizadores: rechazarlos es conservador pero podría diferir de su intención.
- La forma de `GET /estado` es propia; si el evaluador espera otra, el cambio es acotado a `shared`.
- Los límites de largo `MAX_IDENTIFIER_LENGTH` (64) y `MAX_IDEMPOTENCY_KEY_LENGTH` (128) son técnicos, no oficiales.
- `ClinicalTime` usa `Date.UTC` solo como aritmética sobre una línea de tiempo sin zona. No consulta la hora del sistema.

## Condiciones para revisar la decisión

- Nuevos datos oficiales con reingresos, re-triage, altas sin atención o zona horaria.
- Necesidad de un reloj de sistema en vivo (definir zona del servicio por configuración).
- Crecimiento del contrato que justifique una librería de esquemas.
