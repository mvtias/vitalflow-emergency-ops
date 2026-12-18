# Pruebas de aceptación (orientadas a oficiales)

Los fixtures viven en `data/official/ejemplos_aceptacion.json`. **No versionar el contenido** hasta autorización; las pruebas los cargan desde la ruta local (`VITALFLOW_OFFICIAL_DATA_DIR` o `data/official/`) en tiempo de ejecución.

## Reloj de referencia

Fecha del dataset: `2026-12-16`. Cada caso se evalúa con un reloj fijo en el instante del corte (o en la última `fecha_hora` válida para el stream completo).

## Numeración

La numeración canónica es la del enunciado (CA1–CA6); los casos del JSON se identifican como EJ1–EJ6. La equivalencia con la numeración previa del repositorio está en [requirements-matrix.md](./requirements-matrix.md#1-equivalencia-de-numeración).

## Suite integral (VF-015)

`tests/acceptance/official-acceptance.integration-spec.ts` ejecuta el motor completo sobre PostgreSQL real (esquema aislado y recién migrado por caso) con el stream oficial local, y para CA5/CA6 el simulador de camas real (VF-009) con el conector resiliente (VF-010).

| Criterio | Ancla oficial                                        | Aserción                                                                                                                                                                                   |
| -------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| CA1      | EJ1 (`criterios_1_y_2`)                              | Orden relativo y categoría efectiva de los pacientes nombrados (`compareReplay`, sin diferencias)                                                                                          |
| CA2      | EJ1 (`escalada`, `motivo`)                           | Escalamiento y motivo coinciden; el motivo y la categoría destino están persistidos en el episodio                                                                                         |
| CA3      | EJ2, EJ3 (`dia_completo`)                            | Recibidos y duplicados ignorados al corte; reprocesar el mismo tramo sobre el mismo almacén no acepta nada y deja idénticos episodios (con versión), decisiones, alertas y cola            |
| CA4      | EJ4 (`rechazados`)                                   | Rechazos al corte iguales como conjunto, todos de estado (ninguno estructural); cada uno persistido con código y exactamente una auditoría `EVENT_REJECTED`                                |
| EJ5      | `dia_completo.cola_esperada`                         | Cola completa al corte, exacta                                                                                                                                                             |
| EJ6 / R7 | `dia_completo.alertas_saturacion_a_lo_largo_del_dia` | Alertas del stream completo, exactas                                                                                                                                                       |
| CA5      | Contrato de camas                                    | Para el primero de la cola calculada: 503, 503, 200 ⇒ `ASSIGNED` en 3 intentos y una sola asignación en `GET /estado`; repetir con la misma clave devuelve el mismo box; la cola no cambia |
| CA6      | Contrato de camas                                    | Simulador siempre en 503 ⇒ `PENDING_BOX` en 3 intentos, 0 asignaciones remotas; estado persistido intacto y el paciente sigue primero en la cola                                           |

Reglas de la suite:

- Las expectativas oficiales solo se comparan (`goldenCasesFromAcceptanceExamples` + `compareReplay`); no son entrada del motor ni se copian al código.
- Los pacientes de CA5/CA6 se toman de la cola calculada por el motor, no del archivo oficial.
- Sin archivos oficiales la suite se omite con aviso; sin base de datos se omite fuera de CI y falla en CI.
- `parseAcceptanceExamples` rechaza campos desconocidos en todos los niveles, valida `nota` opcional como texto y devuelve una copia normalizada (M2).

## Complementos

- Resiliencia del conector bajo caos sembrado, concurrencia y reconciliación: `tests/beds/beds-chaos-resilience.integration-spec.ts` (VF-016).
- Replay en orden cronológico y determinismo: `tests/persistence/official-replay.integration-spec.ts` (VF-013).

## Estado

CA1–CA6 y EJ1–EJ6: **automatizados y en verde en local** (PostgreSQL real + archivos oficiales). R6 completo desde VF-021: CA5/CA6 verifican además el registro persistente (`bed_assignments`) y la auditoría `BED_ASSIGNMENT_*` (Q37 cerrada).
