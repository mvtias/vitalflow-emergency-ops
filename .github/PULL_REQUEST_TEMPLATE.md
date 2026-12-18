## Resumen

-

## Tipo de cambio

- [ ] `feat` — nueva capacidad
- [ ] `fix` — corrección
- [ ] `docs` — solo documentación
- [ ] `chore` — tooling / scaffolding
- [ ] `refactor` — sin cambio de comportamiento
- [ ] `test` — solo pruebas

## Checklist de arquitectura

- [ ] La lógica de dominio permanece fuera de controladores y adaptadores NestJS
- [ ] Sin imports de Prisma / NestJS dentro de `domain/`
- [ ] Sin contratos oficiales inventados ni PII de pacientes
- [ ] Docs actualizadas cuando cambia el comportamiento o las decisiones

## Plan de pruebas

- [ ] `npm ci`
- [ ] `npm run lint`
- [ ] `npm run typecheck`
- [ ] `npm run build`
- [ ] `npm test`
- [ ] Verificación manual de `GET /api/health` si aplica

## Notas para revisores

-
