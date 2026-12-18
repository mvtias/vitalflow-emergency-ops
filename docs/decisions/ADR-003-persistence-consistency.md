# ADR-003 — Persistencia y consistencia transaccional

## Estado

Aceptado (fundación); modelo de dominio diferido

## Contexto

El estado de cola, brechas de SLA y escalamientos requerirán actualizaciones durables y consistentes. Los esquemas oficiales ya están disponibles en local, pero el modelado de negocio aún no se implementa.

## Decisión

- Usar **PostgreSQL** como sistema de registro
- Usar **Prisma** como ORM / herramienta de migraciones
- Mantener el schema Prisma en la raíz del repo (`prisma/`)
- En fundación, solo la tabla mínima `system_health_checks`
- Cuando comiencen escrituras de dominio: preferir actualizaciones en **una sola transacción** para cambios de estado relacionados; evitar dual-writes sin outbox/idempotencia explícita

## Alternativas evaluadas

1. SQL crudo — control total, más fricción.
2. TypeORM — alternativa madura.
3. Prisma (elegida) — DX y migraciones claras para el equipo.

## Ventajas / desventajas

- Ventajas: migraciones reproducibles; tipado de cliente.
- Desventajas: no filtrar Prisma al dominio (requiere mapeo).

## Consecuencias

- Reproducibilidad local vía Docker Compose
- Las tablas de dominio llegarán en migraciones posteriores tras revisar contratos
- Los tipos Prisma permanecen en infraestructura; mapear a modelos de dominio en los bordes
