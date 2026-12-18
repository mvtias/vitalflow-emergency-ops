# Política de seguridad

## Versiones soportadas

| Versión | Soporte                             |
| ------- | ----------------------------------- |
| 1.0.x   | Sí (versión de entrega del desafío) |
| 0.1.x   | Histórico (fundación inicial)       |

## Reporte

Reportar vulnerabilidades sospechosas de forma privada al propietario del repositorio. No abrir issues públicos con detalles de explotación.

## Restricciones del proyecto

- Sin secretos en Git (`.env` está ignorado; usar `.env.example`)
- Los artefactos oficiales del desafío permanecen en local hasta autorización de publicación
- Sin datos reales de pacientes; el dataset es ficticio
- La visibilidad del repositorio debe permanecer **privada** salvo instrucción de los organizadores
- No activar productos de seguridad de GitHub de pago si no están incluidos en el plan

## Higiene de dependencias

El CI ejecuta `npm audit --omit=dev --audit-level=high`. Resolver hallazgos high/critical de producción antes de tags de release.

## Auditoría registrada

El informe consolidado de seguridad, dependencias, fronteras hexagonales e higiene del repositorio está en [`docs/security-quality-audit.md`](./docs/security-quality-audit.md), respaldado por `tests/security/security-quality-audit.integration-spec.ts` en CI.
