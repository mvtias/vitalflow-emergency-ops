# Índice de documentación

Punto de navegación de la documentación técnica de VitalFlow.

## Entrada

| Documento                             | Contenido                                       |
| ------------------------------------- | ----------------------------------------------- |
| [README.md](../README.md)             | Instalación, ejecución y estado del proyecto    |
| [AGENTS.md](../AGENTS.md)             | Reglas compartidas de ingeniería (fuente única) |
| [CLAUDE.md](../CLAUDE.md)             | Instrucciones para Claude Code                  |
| [CONTRIBUTING.md](../CONTRIBUTING.md) | Colaboración, DoR/DoD, flujo Git                |
| [SECURITY.md](../SECURITY.md)         | Seguridad                                       |
| [CHANGELOG.md](../CHANGELOG.md)       | Historial de versiones                          |

## Desafío y requisitos

| Documento                                                | Contenido                              |
| -------------------------------------------------------- | -------------------------------------- |
| [challenge.md](./challenge.md)                           | Alcance del Problema 5                 |
| [requirements-matrix.md](./requirements-matrix.md)       | Trazabilidad R1–R7 / CA1–CA6 / EJ1–EJ6 |
| [acceptance-tests.md](./acceptance-tests.md)             | Criterios de aceptación oficiales      |
| [open-questions.md](./open-questions.md)                 | Ambigüedades pendientes                |
| [official-data-analysis.md](./official-data-analysis.md) | Resumen público del análisis de datos  |

## Arquitectura e integración

| Documento                                            | Contenido                                   |
| ---------------------------------------------------- | ------------------------------------------- |
| [architecture.md](./architecture.md)                 | Arquitectura actual y orientación a eventos |
| [domain-model.md](./domain-model.md)                 | Modelo de dominio, estados e invariantes    |
| [data-dictionary.md](./data-dictionary.md)           | Diccionario de datos                        |
| [integration-contract.md](./integration-contract.md) | Contrato del simulador de camas             |
| [api-inbound-proposal.md](./api-inbound-proposal.md) | Propuesta mínima de endpoints HTTP inbound  |
| [decisions/](./decisions/)                           | ADRs                                        |

## Calidad y entrega

| Documento                                                | Contenido                                                   |
| -------------------------------------------------------- | ----------------------------------------------------------- |
| [testing-strategy.md](./testing-strategy.md)             | Estrategia de pruebas (unitarias, PG, caos, aceptación)     |
| [observability.md](./observability.md)                   | Catálogo de métricas operacionales libres de PII (VF-014)   |
| [performance-baseline.md](./performance-baseline.md)     | Benchmark reproducible de replay y línea base (VF-017)      |
| [security-quality-audit.md](./security-quality-audit.md) | Auditoría de seguridad, dependencias y guardas CI (VF-018)  |
| [release-runbook.md](./release-runbook.md)               | Runbook de entrega, demo en vivo y defensa técnica (VF-020) |
| [deployment-guide.md](./deployment-guide.md)             | Análisis y guía de despliegue opcional económico (VF-022)   |
| [postman/](./postman/)                                   | Colección Postman v2.1 y ambiente local (endpoints reales)  |
| [development-plan.md](./development-plan.md)             | Plan por etapas y estado real VF-001 a VF-022               |
| [ai-usage.md](./ai-usage.md)                             | Registro factual e informe consolidado de uso de IA         |
| [handoff-to-claude.md](./handoff-to-claude.md)           | Traspaso y protocolo de colaboración con Claude Code        |
| [delivery-anonymity.md](./delivery-anonymity.md)         | Procedimiento de entrega anónima                            |

## Solo local (no publicar)

| Ubicación        | Contenido                                                                               |
| ---------------- | --------------------------------------------------------------------------------------- |
| `docs/local/`    | Análisis detallado, manifiestos SHA-256, informes de auditoría con material restringido |
| `data/official/` | Artefactos oficiales del desafío (excepto README)                                       |

## Diagrama de navegación

```mermaid
flowchart TD
  README[README] --> AGENTS
  README --> DocsIndex[docs/README]
  AGENTS --> Handoff[handoff-to-claude]
  DocsIndex --> Challenge
  DocsIndex --> Architecture
  DocsIndex --> Matrix[requirements-matrix]
  DocsIndex --> Testing[testing-strategy]
  Handoff --> Official[data/official local]
  Matrix --> Issues[Issues VF]
```
