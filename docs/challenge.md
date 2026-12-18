# Desafío — Problema 5

## Título

**Urgencia: quién sigue y a quién se le pasó el tiempo**  
Pista: Back-end e integraciones (AI Build Day UC CHRISTUS)

## Estado de los oficiales

Los artefactos oficiales están disponibles **en local** bajo `data/official/` (gitignored excepto README).

| Archivo                     | Rol                                                 |
| --------------------------- | --------------------------------------------------- |
| `LEEME.txt`                 | Leyenda del dataset e indicaciones de procesamiento |
| `eventos.jsonl`             | Flujo de eventos (311 líneas)                       |
| `tiempos_objetivo.json`     | Minutos máximos de espera por categoría de triage   |
| `sistema_camas_simulado.md` | Contrato de la API simulada de camas                |
| `ejemplos_aceptacion.json`  | Colas esperadas, rechazos, alertas de saturación    |

**Publicación:** no subir el contenido oficial hasta que los organizadores lo autoricen.

## Enunciado (alineado a oficiales)

Construir un motor de operaciones de urgencia tolerante a eventos que:

1. Ingiera eventos ficticios (llegada, triage, inicio de atención, alta, hospitalización)
2. Mantenga una cola de atención explicable usando la **categoría efectiva tras escalamiento**
3. Detecte incumplimientos de tiempos objetivo oficiales por categoría
4. Aplique escalamiento según el patrón oficial de umbrales (ver motivos de aceptación)
5. Asigne boxes mediante una **API de camas simulada con fallas**, con claves idempotentes y reintentos acotados
6. Emita alertas de saturación según los fixtures de aceptación

Día de referencia del dataset: **2026-12-16** (ficticio).

## Hechos medidos del dataset (sin volcar payloads)

| Hecho                                  | Valor                                 |
| -------------------------------------- | ------------------------------------- |
| Líneas de eventos                      | 311                                   |
| Ids de evento únicos                   | 302                                   |
| Extras por duplicados                  | 9 en total; **5** en/antes de `12:00` |
| Eventos en/antes de `2026-12-16T12:00` | 161                                   |
| Pacientes distintos                    | 102                                   |
| Rango horario                          | ~06:00–18:37 reloj ficticio local     |
| Inversiones cronológicas en el archivo | 0 observadas                          |

## Tipos de evento

`llegada` | `triage` (+ `categoria` 1–5) | `inicio_atencion` (+ `box`) | `alta` | `hospitalizacion`

Formato de tiempo: `YYYY-MM-DDTHH:mm` (precisión a minuto, sin zona horaria).

## Fuera de alcance

Frontend, auth, integraciones clínicas reales, APIs de IA en runtime, cloud lock-in, datos reales de pacientes.

## Prioridad de fuentes

Si supuestos previos del scaffolding contradicen los archivos oficiales, **ganan los oficiales**. Documentar brechas en `docs/open-questions.md`.
