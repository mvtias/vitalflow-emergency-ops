# ADR-002 — TypeScript y NestJS

## Estado

Aceptado

## Contexto

El desafío requiere un back-end Node.js profesional con modularidad clara, validación y documentación. El equipo estandariza TypeScript en modo estricto.

## Decisión

- Usar **Node.js 24 LTS** con **TypeScript strict**
- Usar **NestJS** para el monolito modular de la API (DI, módulos, pipes, filters)
- Exponer OpenAPI vía `@nestjs/swagger`
- Mantener el simulador de camas como proceso HTTP Node mínimo hasta que el dominio justifique Nest allí

## Alternativas evaluadas

1. Express + TypeScript manual — menos convención DI/módulos.
2. NestJS (elegida) — DI, pipes, OpenAPI integrados.
3. Fastify puro — viable, menos ecosistema “enterprise” listo.

## Ventajas / desventajas

- Ventajas: productividad y estructura.
- Desventajas: acoplamiento en adaptadores (aceptable).

## Consecuencias

- Tipado fuerte y límites de módulo consistentes
- NestJS acopla la capa de _adaptadores_; el dominio permanece portable
- Curva de aprendizaje aceptable para el alcance del desafío
