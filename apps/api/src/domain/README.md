# Capa de dominio

Aquí viven modelos de dominio puros, value objects y servicios de dominio.

**Estado (VF-002):** value objects (`value-objects/`), entidad `PatientEpisode` y máquina de estados (`patient/`), política de tiempos objetivo (`policies/`), eventos de dominio e idempotencia (`events/`), estado de integración de box (`beds/`) y errores (`errors.ts`). Ver `docs/domain-model.md`.
El código de dominio no debe importar NestJS, Prisma ni adaptadores HTTP.
