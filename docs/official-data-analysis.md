# Análisis de datos oficiales (resumen público)

Los dumps detallados, hashes y listados a nivel paciente viven en **`docs/local/`** (gitignored). Esta página resume hechos seguros de versionar.

## Inventario

Cinco archivos oficiales presentes en local bajo `data/official/` (ver README de la carpeta). El contenido no se publica en GitHub.

## Características del flujo

- **311** eventos JSONL; **302** valores únicos de `event_id`
- **9** ids duplicados (payloads consecutivos idénticos); **5** ocurrencias duplicadas en/antes de `2026-12-16T12:00`
- **161** eventos en/antes del corte de mediodía (coincide con aceptación)
- El orden del archivo está **ordenado cronológicamente** por `fecha_hora` (0 inversiones adyacentes observadas)
- LEEME menciona eventos “fuera de orden” intencionales — tratarlos como **anomalías de ciclo/proceso**, no desorden de timestamps, salvo prueba en contrario

## Alineación con aceptación (alto nivel)

| Afirmación oficial                     | Verificación local                                                                |
| -------------------------------------- | --------------------------------------------------------------------------------- |
| 311 líneas                             | Confirmado                                                                        |
| Conteos de duplicados / corte mediodía | Confirmado (5 dups; 161 eventos)                                                  |
| Cuatro ids rechazados listados         | Presentes en el flujo; coinciden con transiciones inválidas                       |
| Minutos objetivo C1–C5                 | Cargados desde `tiempos_objetivo.json`                                            |
| Timestamps de alertas de saturación    | Listados en JSON de aceptación (evaluar en tests; no hardcodear en docs públicos) |

## Señal de escalamiento

Los motivos de aceptación muestran escalamiento cuando la espera supera **el doble** del objetivo de la categoría (ejemplo: C4 120×2). Reglas multi-paso y desempates deben probarse contra las colas esperadas oficiales.

## Diferencias vs supuestos tempranos del scaffolding

| Supuesto previo                | Realidad oficial                                                          |
| ------------------------------ | ------------------------------------------------------------------------- |
| Contratos pendientes           | Contratos y fixtures disponibles en local                                 |
| Esquemas inventados prohibidos | Los esquemas pueden derivarse de archivos oficiales                       |
| Placeholders genéricos R1–R7   | Mapeados en `docs/requirements-matrix.md` desde comportamientos oficiales |

Notas forenses completas: `docs/local/official-data-analysis.md`.
