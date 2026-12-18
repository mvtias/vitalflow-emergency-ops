# ADR-001 — Arquitectura hexagonal

## Estado

Aceptado

## Contexto

VitalFlow debe permanecer mantenible y testeable al integrar HTTP, persistencia y un servicio externo de camas poco confiable. Las reglas de negocio evolucionan tras los archivos oficiales.

## Decisión

Adoptar **arquitectura hexagonal** dentro de un **monolito modular NestJS**:

- Las capas de dominio y aplicación se mantienen libres de NestJS y Prisma
- Los adaptadores de entrada/salida viven en los bordes
- Los puertos (interfaces) se introducirán cuando existan casos de uso

## Alternativas evaluadas

1. CRUD NestJS sin capas — más rápido, peor testeabilidad del dominio.
2. Microservicios tempranos — complejidad operativa injustificada.
3. Hexagonal modular (elegida) — bordes claros con monolito operable.

## Ventajas / desventajas

- Ventajas: dominio testeable; sustitución de adapters.
- Desventajas: más carpetas; disciplina de imports.

## Consecuencias

- Un poco más de estructura que un layout NestJS CRUD por defecto
- Permite sustituir el simulador de camas y la persistencia en pruebas
- Evita divisiones prematuras en microservicios
