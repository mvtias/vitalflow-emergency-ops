# Runbook de entrega y defensa técnica (VF-020)

Guía reproducible para verificar, demostrar y liberar **VitalFlow — Emergency Operations Engine** (`VF-001` a `VF-021`) para la defensa técnica del desafío AI Build Day UC CHRISTUS (Problema 5).

> **Alcance:** backend orientado a eventos en monolito modular hexagonal (NestJS + TypeScript strict + PostgreSQL 16 + Prisma). Sin frontend, sin autenticación, sin servicios cloud obligatorios y **sin llamadas ni dependencias de IA en runtime**.

---

## 1. Requisitos previos e instalación limpia

- Node.js **24** LTS ([`.nvmrc`](../.nvmrc)) y npm **10+**
- Docker + Docker Compose (PostgreSQL 16 en puerto host **5433**)
- Opcional para pruebas de aceptación oficiales: colocar los cinco archivos oficiales localmente en `data/official/` (gitignored; ver [`data/official/README.md`](../data/official/README.md)).

```bash
cp .env.example .env
npm ci
npm run prisma:generate
docker compose up -d postgres
npm run prisma:migrate:deploy
```

---

## 2. Verificación completa (umbral de calidad)

### 2.1 Pipeline estándar (sin requerir datos oficiales)

```bash
npm run ci
npm test
```

- `npm run ci` ejecuta en secuencia: `format:check`, `lint`, `typecheck`, `build`, `test:cov` (cobertura unitaria de `apps/api` con umbrales mínimos + pruebas de integración: persistencia PostgreSQL, caos, observabilidad, benchmark y guardas de seguridad ADR-001) y `audit:ci` (0 vulnerabilidades `high`/`critical` en producción).
- `npm test` ejecuta las pruebas unitarias de todos los workspaces (`packages/shared`, `apps/beds-simulator` y `apps/api`) junto con la suite de integración.

### 2.2 Verificación integral con PostgreSQL real y datos oficiales locales

```bash
CI=true VITALFLOW_OFFICIAL_DATA_DIR=./data/official npm run test:integration
```

Valida extremo a extremo **CA1–CA6**, **EJ1–EJ6**, **R1–R7** (incluido R6 «falla registrada» de VF-021 con persistencia en `bed_assignments` y auditoría `BED_ASSIGNMENT_*`), replay determinista, alertas de saturación, concurrencia real sobre PostgreSQL y guardas de seguridad/arquitectura. Sin `data/official/`, las suites oficiales se omiten limpiamente sin fallar el pipeline.

---

## 3. Guion de demostración técnica en vivo

### Paso 0 — Demo técnica reproducible sin dependencias externas (14 pasos sintéticos)

```bash
npm run demo
```

Ejecuta con los casos de uso reales y servidores HTTP loopback los 14 pasos del desafío (ingreso, triage, cola, SLA, escalamiento, motivo en bitácora, duplicado, rechazo, asignación 1 intento, recuperación 2×503, agotamiento a `PENDING_BOX` persistido y en cola, saturación C3 ≥ 5 + enfriamiento 60 min, y métricas sin PII).

### Paso 1 — Levantar simulador de camas y API

En dos terminales:

```bash
# Terminal 1: simulador HTTP de camas (puerto 3001, semilla reproducible opcional)
BEDS_SIMULATOR_SEED=42 BEDS_SIMULATOR_FAST_MODE=true npm run start:beds-simulator

# Terminal 2: API VitalFlow (puerto 3000)
npm run start:api
```

Verificar salud y documentación OpenAPI:

```bash
curl http://localhost:3000/api/health
curl http://localhost:3001/health
curl http://localhost:3001/estado
```

- Swagger local: `http://localhost:3000/docs`

### Paso 2 — Probar resiliencia del simulador de camas (idempotencia por `clave`)

```bash
curl -X POST http://localhost:3001/asignar \
  -H "Content-Type: application/json" \
  -d '{"paciente_id":"PAC-DEMO-01","clave":"asignacion-PAC-DEMO-01"}'

curl http://localhost:3001/estado
```

Repetir el mismo `POST /asignar` con idéntica `clave` devuelve el mismo `box` sin crear doble asignación (ADR-005 / R5).

### Paso 3 — Demostrar aceptación oficial completa (CA1–CA6, R1–R7)

Requiere PostgreSQL en ejecución (`docker compose up -d postgres`; con `CI=true` la suite falla explícitamente si la base de datos no responde):

```bash
CI=true VITALFLOW_OFFICIAL_DATA_DIR=./data/official \
  npx jest --config tests/jest.integration.config.ts --runInBand \
  tests/acceptance/official-acceptance.integration-spec.ts
```

Demuestra sobre PostgreSQL 16 real (esquema aislado `vf_test_*` por caso):

- **CA1 + CA2 (EJ1):** cola ordenada por categoría efectiva y espera, escalamiento de C3–C5 con espera > 2 × objetivo original y motivo persistido.
- **CA3 + CA4 (EJ2–EJ5):** idempotencia ante duplicados (reprocesamiento idéntico) y rechazo informado con auditoría `EVENT_REJECTED`.
- **R7 (EJ6):** alertas de saturación (≥ 5 pacientes C3 efectivos en `WAITING_CARE`, enfriamiento móvil de 60 min).
- **CA5 + CA6 (R5 + R6 / VF-021):** reintentos acotados con la misma clave sin doble box, degradación a `PENDING_BOX` manteniendo al paciente en `WAITING_CARE` en su posición de cola, falla persistida en `bed_assignments` y cada intento auditado en `audit_entries`.

### Paso 4 — Demostrar benchmark reproducible de replay de día completo

```bash
# Sintético en memoria (~14 ms)
npm run benchmark:replay -- --dataset=synthetic --storage=memory --iterations=5 --warmup=1

# Sintético sobre PostgreSQL 16 real en esquema aislado vf_bench_* (~4–5 s)
# Nota: el CLI lee DATABASE_URL directamente desde process.env (no carga .env automáticamente)
DATABASE_URL="postgresql://vitalflow:vitalflow@localhost:5433/vitalflow" \
  npm run benchmark:replay -- --dataset=synthetic --storage=postgres --iterations=3 --warmup=1
```

Salida estrictamente agregada (percentiles `min`/`median`/`p95`/`max`/`mean`, `eventsPerSecond`, 0 payloads ni identificadores de pacientes). Ver línea base en [`performance-baseline.md`](./performance-baseline.md).

### Paso 5 — Demostrar guardas automatizadas de seguridad y arquitectura

```bash
npx jest --config tests/jest.integration.config.ts --runInBand \
  tests/security/security-quality-audit.integration-spec.ts
npm run audit:ci
```

Confirma en vivo las fronteras hexagonales (ADR-001), prohibición de `any`/`@ts-ignore`/`eslint-disable`, 0 fugas de secretos/rutas/datos oficiales en `git ls-files` y 0 vulnerabilidades en dependencias de producción.

---

## 4. Checklist de defensa técnica y trazabilidad

| Dimensión                  | Verificación                                                                                                                                                | Evidencia                                                                                          |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Requisitos R1–R7           | Todos cumplidos e integrados (incluye R6 «falla registrada» cerrado en VF-021 / Q37)                                                                        | [`requirements-matrix.md`](./requirements-matrix.md)                                               |
| Aceptación CA1–CA6 / EJ1–6 | 7/7 casos en verde sobre PostgreSQL real + simulador real + stream oficial local                                                                            | [`acceptance-tests.md`](./acceptance-tests.md)                                                     |
| Arquitectura hexagonal     | `domain` y `shared` sin NestJS/Prisma; `application` sin NestJS/`@prisma/client`; verificado automáticamente en CI                                          | [`architecture.md`](./architecture.md), [`ADR-001`](./decisions/ADR-001-hexagonal-architecture.md) |
| Concurrencia y ACID        | Control optimista (`version`), `RetryingUnitOfWork` (Q32), bloqueo consultivo `lockEvaluation` sin interbloqueos (Q33)                                      | [`open-questions.md`](./open-questions.md), `tests/persistence/`                                   |
| Resiliencia y caos         | Timeout 3 s, máx. 2 reintentos, reconciliación vía `GET /estado` (`ReconcileBedAssignmentsUseCase`), pruebas con semillas                                   | [`integration-contract.md`](./integration-contract.md), `tests/beds/`                              |
| Observabilidad sin PII     | Profundidad de cola, brechas SLA, alertas y tasa 503 emitidas post-commit sin identificadores personales                                                    | [`observability.md`](./observability.md)                                                           |
| Rendimiento                | Benchmark reproducible memoria (~14 ms) y PostgreSQL (~4,1–5,3 s por día completo)                                                                          | [`performance-baseline.md`](./performance-baseline.md)                                             |
| Seguridad e higiene Git    | Repositorio **privado**, 0 vulnerabilidades en prod, 0 secretos/rutas/payloads oficiales en Git, cobertura `apps/api` 97,00 % líneas (umbral ≥ 70 % líneas) | [`security-quality-audit.md`](./security-quality-audit.md), [`SECURITY.md`](../SECURITY.md)        |
| Gobernanza IA              | Registro factual completo; revisión cruzada independiente; **cero IA en runtime**                                                                           | [`ai-usage.md`](./ai-usage.md)                                                                     |

### Preguntas frecuentes de defensa técnica

1. **¿Por qué `ClinicalTime` sin zona horaria (ADR-005)?** Los eventos oficiales expresan hora clínica local a minuto sin offset; usar `Date` con zona del proceso produciría desplazamientos silenciosos entre entornos/DST.
2. **¿Por qué `bed_assignments` está separada de `patient_episodes` (VF-021 / Q37)?** Para no mezclar el estado de integración externa (`PENDING_BOX` / box remoto) con el estado clínico (`WAITING_CARE` / `care_box` confirmado por evento `inicio_atencion`), preservando CA5/CA6 y el replay determinista.
3. **¿Cómo se evitan interbloqueos y actualizaciones perdidas bajo concurrencia (VF-011)?** Control optimista por columna `version` (`Q19`), reintento de la unidad de trabajo completa ante conflictos transitorios (`Q32`) y adquisición del bloqueo consultivo antes de leer/escribir filas cuando operan reglas (`Q33`).
4. **¿Qué ocurre si un evento tardío llega con hora anterior a una alerta/triage/escalamiento (Q31)?** Se confirma el evento válido (R1) y se audita `OPERATIONAL_EVALUATION_SKIPPED` sin romper la ingestión ni evaluar en el pasado; el dataset oficial reporta 0 omisiones.

---

## 5. Procedimiento de higiene y release `v1.0.0` (ejecución por Technical Lead)

Antes de promover `develop` → `main` y etiquetar la entrega final, el **Technical Lead** debe verificar:

1. **Privacidad e higiene del repositorio:**
   ```bash
   gh repo view --json isPrivate,nameWithOwner
   git ls-files data/official/ docs/local/ .env
   ```
   Confirmar `isPrivate: true`, únicamente `data/official/README.md` rastreado bajo `data/official/`, y salida vacía para `docs/local/` y `.env`.
2. **CI en verde** sobre el `HEAD` final de `develop` (incluyendo VF-020).
3. **Revisión de preguntas abiertas no bloqueantes** ([`open-questions.md`](./open-questions.md)): Q6 (publicación de oficiales), Q7 (política de anonimato — ver [`delivery-anonymity.md`](./delivery-anonymity.md)).
4. **Promoción a `main` y etiqueta (solo con autorización/ejecución del Technical Lead):**
   ```bash
   git checkout main
   git pull origin main
   git merge --no-ff origin/develop -m "release: v1.0.0 VitalFlow Emergency Operations Engine"
   git tag -a v1.0.0 -m "Release v1.0.0 — VitalFlow Emergency Operations Engine (VF-001 a VF-021)"
   git push origin main --follow-tags
   ```
