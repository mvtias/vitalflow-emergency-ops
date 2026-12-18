# Plan de desarrollo

Seguimiento factual por etapas e issues (`VF-001` a `VF-021`).

## Etapa 0 — Fundación técnica (`VF-001`) — Completada

| Entregable                           | Estado     | Evidencia                                                      |
| ------------------------------------ | ---------- | -------------------------------------------------------------- |
| Monorepo npm workspaces              | Completado | `apps/api`, `apps/beds-simulator`, `packages/shared`           |
| API NestJS + health + Swagger        | Completado | `GET /api/health`, `/docs`, `tests/health.integration-spec.ts` |
| Prisma + PostgreSQL vía Compose      | Completado | `docker-compose.yml` (puerto host `5433`), migraciones         |
| Tooling (ESLint, Prettier, Jest, CI) | Completado | `.github/workflows/ci.yml`, `npm run ci`                       |
| Docs de agentes                      | Completado | `AGENTS.md`, `CLAUDE.md`, `docs/handoff-to-claude.md`          |

## Etapa 1 — Contratos oficiales y dominio base (`VF-002`) — Completada

| Entregable                                | Estado     | Evidencia                                                   |
| ----------------------------------------- | ---------- | ----------------------------------------------------------- |
| Análisis de artefactos oficiales (local)  | Completado | `docs/challenge.md`, `docs/official-data-analysis.md`       |
| Contratos compartidos y parsers estrictos | Completado | `packages/shared/src/contracts/*` (M2 endurecido en VF-015) |
| Modelo de dominio, invariantes y puertos  | Completado | `apps/api/src/domain/*`, `docs/domain-model.md`, ADR-005    |

## Etapa 2 — Núcleo de dominio y persistencia (`VF-003` a `VF-008`, `VF-011`) — Completada

| Issue  | Entregable                                                                  | Estado                 |
| ------ | --------------------------------------------------------------------------- | ---------------------- |
| VF-003 | Motor de eventos (recepción + cronológico Q15)                              | Integrado en `develop` |
| VF-004 | Idempotencia persistente (`processed_events`)                               | Integrado en `develop` |
| VF-005 | Episodios, auditoría mínima y `PrismaUnitOfWork`                            | Integrado en `develop` |
| VF-006 | Cola de prioridad (proyección Q5 + SLA Q22)                                 | Integrado en `develop` |
| VF-007 | Escalamiento C3–C5 (> 2× objetivo, Q25–Q27)                                 | Integrado en `develop` |
| VF-008 | Alertas de saturación C3 ≥ 5 / 60 min (Q3, Q28–Q31)                         | Integrado en `develop` |
| VF-011 | Concurrencia, reintentos `RetryingUnitOfWork` y orden de bloqueos (Q32–Q33) | Integrado en `develop` |

## Etapa 3 — Integraciones, auditoría, replay y caos (`VF-009`, `VF-010`, `VF-012`, `VF-013`, `VF-016`) — Completada

| Issue  | Entregable                                                      | Estado                 |
| ------ | --------------------------------------------------------------- | ---------------------- |
| VF-009 | Simulador local de camas con fallas `503`, latencia y semilla   | Integrado en `develop` |
| VF-010 | Conector HTTP resiliente (3 s, ≤ 2 reintentos, `PENDING_BOX`)   | Integrado en `develop` |
| VF-012 | Consultas explicables de bitácora e índices (Q36)               | Integrado en `develop` |
| VF-013 | Replay determinista hasta cortes y comparación golden (Q35)     | Integrado en `develop` |
| VF-016 | Suite determinista de caos, concurrencia y reconciliación (Q34) | Integrado en `develop` |

## Etapa 4 — Validación oficial, observabilidad, endurecimiento y entrega (`VF-014`, `VF-015`, `VF-017` a `VF-021`) — Completada en `develop`

| Issue  | Entregable                                                                            | Estado                                               |
| ------ | ------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| VF-015 | Aceptación oficial integral CA1–CA6 / EJ1–EJ6 + M2                                    | Integrado en `develop`                               |
| VF-014 | Observabilidad y métricas operacionales sin PII                                       | Integrado en `develop`                               |
| VF-017 | Benchmark reproducible de replay y línea base                                         | Integrado en `develop`                               |
| VF-018 | Auditoría de seguridad, guardas ADR-001 y cobertura                                   | Integrado en `develop`                               |
| VF-019 | Consolidación de documentación e informe de uso de IA                                 | Integrado en `develop`                               |
| VF-021 | Persistencia y auditoría de fallas de asignación de box (R6 / Q37)                    | Integrado en `develop`                               |
| VF-020 | Release final, runbook de defensa y chequeo de higiene                                | Liberado en `main` (`v1.0.0`)                        |
| VF-022 | Entrega profesional: README jurado, `npm run demo`, Swagger, Postman, guía despliegue | En revisión (`feature/VF-022-professional-delivery`) |

## Acuerdos de trabajo vigentes

- Los archivos oficiales locales bajo `data/official/` prevalecen ante cualquier supuesto previo; toda brecha abierta se registra en `docs/open-questions.md`.
- Toda rama se revisa de forma independiente (auditoría cruzada) y pasa CI verde antes de integrarse en `develop`.
- Ningún agente autoaprueba su propio código ni modifica `main` sin autorización explícita del Technical Lead.
