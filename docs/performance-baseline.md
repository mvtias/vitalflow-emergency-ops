# Línea base de rendimiento — Replay de eventos (VF-017)

Mediciones reproducibles del motor de replay (`ReplayToCutoffUseCase`) sobre streams de un día completo, tanto en memoria como contra PostgreSQL real en esquema aislado.

## 1. Cómo ejecutar el benchmark

```bash
# Día completo sintético (100 pacientes, 341 eventos, sin dependencias externas)
npm run benchmark:replay -- --dataset=synthetic --storage=memory --patients=100 --iterations=10 --warmup=2

# Día completo sintético sobre PostgreSQL real (crea y elimina esquema aislado vf_bench_*)
npm run benchmark:replay -- --dataset=synthetic --storage=postgres --patients=100 --iterations=3 --warmup=1

# Dataset oficial local (requiere data/official/ o VITALFLOW_OFFICIAL_DATA_DIR; emite solo estadísticas agregadas)
npm run benchmark:replay -- --dataset=official --storage=memory --iterations=10 --warmup=2
npm run benchmark:replay -- --dataset=official --storage=postgres --iterations=3 --warmup=1
```

Flags disponibles:

- `--dataset=synthetic|official` (por defecto `synthetic`).
- `--storage=memory|postgres` (por defecto `memory`). Con `postgres` se crea un esquema temporal aislado (`vf_bench_<hex>`), se aplican migraciones versionadas una vez, se truncan solo las tablas de ese esquema antes de cada iteración y se elimina el esquema al finalizar (`DROP SCHEMA ... CASCADE`).
- `--mode=RECEPTION|CHRONOLOGICAL` (por defecto `RECEPTION`).
- `--iterations=N` (por defecto `10` en memoria, `3` en PostgreSQL).
- `--warmup=N` (por defecto `2` en memoria, `1` en PostgreSQL).
- `--patients=N` (solo para `--dataset=synthetic`, por defecto `100`).

El CLI emite **únicamente métricas agregadas** (`minMs`, `medianMs`, `p95Ms`, `maxMs`, `meanMs`, `eventsPerSecond`, conteos de ingestión, largo de cola y total de alertas). Nunca imprime payloads ni identificadores de pacientes.

## 2. Resultados medidos en entorno local

**Entorno:** Windows 11 (Node.js 24 LTS), PostgreSQL 16 local (Docker Compose, puerto 5433), modo `RECEPTION`, evaluación de reglas operacionales (`OperationalRules`) activa en cada evento aceptado.

| Escenario                                           | Almacén       | Líneas | Warmup / Medidas | Min (ms) | Mediana (ms) | p95 (ms) | Máx (ms) | Media (ms) | Throughput (ev/s) |
| --------------------------------------------------- | ------------- | -----: | :--------------: | -------: | -----------: | -------: | -------: | ---------: | ----------------: |
| Sintético (`100` pacientes, `10` dup., `1` rechazo) | Memoria       |    341 |      2 / 10      |    13,04 |        13,89 |    15,18 |    15,28 |      14,08 |         24 218,75 |
| Sintético (`100` pacientes, `10` dup., `1` rechazo) | PostgreSQL 16 |    341 |      1 / 3       | 4 026,57 |     4 077,85 | 4 176,51 | 4 187,47 |   4 097,30 |             83,23 |
| Oficial local (día completo)                        | Memoria       |    311 |      2 / 10      |    12,40 |        13,60 |    14,80 |    14,93 |      13,72 |         22 674,25 |
| Oficial local (día completo)                        | PostgreSQL 16 |    311 |      1 / 3       | 4 574,34 |     5 289,75 | 6 024,70 | 6 106,36 |   5 323,48 |             58,42 |

## 3. Análisis de cuellos de botella

1. **Dominio y proyección en memoria:** el procesamiento completo de un día (`~311–341` eventos con reglas de escalamiento y saturación por evento) toma **~14 ms** (~`0,04 ms/evento`). El dominio puro no es cuello de botella.
2. **Costo por transacción en PostgreSQL:** sobre PostgreSQL 16 local el replay completo toma **~4,1–5,3 s** (`~12–17 ms/evento`), dominado por:
   - Una transacción ACID completa por evento (`BEGIN`, `INSERT processed_events`, lectura/escritura de `patient_episodes`, `INSERT audit_entries`, bloqueo consultivo `pg_advisory_xact_lock`, consulta de episodios en espera y posible `INSERT saturation_alerts`, `COMMIT`).
   - Serialización de reglas operacionales mediante bloqueo consultivo global a nivel de base (`pg_advisory_xact_lock` en `PrismaSaturationAlertStore`, clave fija). Nota operativa: si dos esquemas distintos corren pruebas o benchmarks concurrentes sobre la **misma base de datos PostgreSQL**, comparten la clave del bloqueo consultivo y pueden contender entre sí; el benchmark PostgreSQL debe ejecutarse sin otras suites activas sobre la misma instancia.
3. **Presupuesto de CI:** `tests/performance/replay-benchmark.integration-spec.ts` ejecuta el stream sintético en memoria (umbral holgado anti-flake `< 5 000 ms`, típico `~15 ms`) y, cuando `DATABASE_URL` está disponible, un stream sintético de `30` pacientes sobre PostgreSQL aislado (umbral `< 30 000 ms`, típico `~4,5 s`).

## 4. Alcance y límites

- El objetivo de VF-017 es medir y establecer una línea base reproducible sin optimizar prematuramente ni relajar garantías transaccionales (Q32/Q33).
- No incluye pruebas de carga distribuida ni perfiles HTTP en vivo (sin endpoints de ingestión expuestos).
