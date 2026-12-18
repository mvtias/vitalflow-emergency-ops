# Guía de despliegue económico para demo opcional (sin ejecutar)

> **Estado:** documento de preparación técnica. **No se han creado cuentas, recursos cloud ni despliegues externos**; el despliegue requiere autorización expresa del Technical Lead.

## 1. Requisitos reales de runtime de VitalFlow

Para exponer una demo funcional en línea, la arquitectura actual necesita:

1. **PostgreSQL 16** (base de datos relacional administrada con migraciones vía `npx prisma migrate deploy --schema=prisma/schema.prisma`).
2. **Servicio 1 — `vitalflow-api`** (imagen multi-stage existente en `Dockerfile`, puerto `3000`, `GET /api/health` y Swagger `/docs`; ya ejecuta `prisma migrate deploy` al iniciar).
3. **Servicio 2 — `beds-simulator`** (proceso Node.js 24 ligero `apps/beds-simulator`, puerto `3001`, `GET /health`, `POST /asignar`, `GET /estado`; puede construirse con un `Dockerfile` dedicado o comando de inicio de workspace).

> **Observación sobre el valor de una demo desplegada:** actualmente `apps/api` expone `GET /api/health` y Swagger `/docs`, mientras que el motor operacional se demuestra por CLI (`npm run demo`). Si se autoriza desplegar una demo pública interactiva para el jurado, conviene evaluar en paralelo la aprobación de la propuesta mínima de endpoints HTTP (`docs/api-inbound-proposal.md`) o bien desplegar `vitalflow-api` + `beds-simulator` para demostrar health, Swagger y el contrato HTTP de camas (`POST /asignar` / `GET /estado`).

## 2. Comparativa de plataformas

| Criterio                           | Railway (Recomendada)                                                                                                    | Render                                                                                                             | AWS (ECS Fargate / App Runner + RDS)                                  |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| Compatibilidad NestJS + Docker     | Nativa con `Dockerfile` existente y monorepo npm workspaces                                                              | Nativa con `Dockerfile` o `render.yaml` (Blueprint)                                                                | Nativa, pero requiere ECR, IAM, VPC/Subnets y Security Groups         |
| PostgreSQL 16 administrado         | Incluido en 1 clic dentro del mismo proyecto (red privada interna sin exponer PG)                                        | Disponible como servicio separado (expira tras 30 días en niveles de prueba si existen)                            | RDS PostgreSQL (mínimo ~15–25 USD/mes + configuración de red)         |
| Simulador de camas + API           | Dos servicios en el mismo proyecto conectados por DNS privado (`beds-simulator.railway.internal:3001`)                   | Dos Web Services o Private Service (Private Service suele requerir plan pago)                                      | Dos tareas/servicios + Service Discovery / ALB                        |
| Migraciones Prisma                 | Automáticas en `CMD` del `Dockerfile` (`prisma migrate deploy`)                                                          | Automáticas en `CMD` o Pre-Deploy Command                                                                          | Requiere tarea de migración o entrypoint controlado                   |
| Suspensión por inactividad         | Sin cold-starts largos por defecto si no se activa sleep; respuesta inmediata al jurado                                  | Niveles gratuitos (cuando están disponibles) suspenden tras ~15 min (~30–60 s de cold start)                       | Sin suspensión en RDS/Fargate (cobra por hora continua)               |
| Costo estimado para evaluación     | Bajo y acotado por uso real (crédito de prueba o plan Hobby ~5 USD/mes; **verificar precios vigentes antes de activar**) | Posible costo ~0–14 USD/mes según disponibilidad vigente de tier gratuito/Starter (**verificar precios vigentes**) | Alto y complejo para una demo de evaluación (~25–50+ USD/mes)         |
| Facilidad de eliminación posterior | Muy alta: eliminar el proyecto completo borra API, simulador, Postgres y volúmenes en un clic                            | Alta: eliminar Blueprint / servicios individuales                                                                  | Media-baja: riesgo de olvidar volúmenes EBS, NAT Gateways o snapshots |

## 3. Recomendación principal única: Railway

Se recomienda **Railway** como única alternativa principal para una demo temporal de evaluación porque:

- Reutiliza directamente el `Dockerfile` multi-stage ya probado en CI, sin cambios de arquitectura ni vendor lock-in (cumple ADR-004).
- Permite alojar **PostgreSQL 16 + `vitalflow-api` + `beds-simulator`** en un mismo proyecto con red privada interna (PostgreSQL nunca expuesto a Internet).
- Evita demoras de arranque en frío durante la revisión del jurado y se elimina completamente con una sola acción al cerrar la evaluación.

> **Nota sobre precios y disponibilidad:** no se promete ningún plan gratuito permanente; antes de activar el despliegue se debe confirmar la tarifa vigente en la consola del proveedor y fijar un límite de gasto mensual bajo.

## 4. Variables de entorno requeridas (sin credenciales reales)

### Servicio `vitalflow-api`

| Variable             | Valor ejemplo en despliegue                                              |
| -------------------- | ------------------------------------------------------------------------ |
| `NODE_ENV`           | `production`                                                             |
| `PORT`               | `3000` (o inyectado por plataforma)                                      |
| `API_PREFIX`         | `api`                                                                    |
| `LOG_LEVEL`          | `info`                                                                   |
| `SERVICE_NAME`       | `vitalflow-api`                                                          |
| `DATABASE_URL`       | Referencia interna al servicio PostgreSQL (`${{Postgres.DATABASE_URL}}`) |
| `BEDS_SIMULATOR_URL` | `http://<host-interno-simulador>:3001`                                   |

### Servicio `beds-simulator`

| Variable                   | Valor ejemplo en despliegue                |
| -------------------------- | ------------------------------------------ |
| `BEDS_SIMULATOR_PORT`      | `3001` (o inyectado por plataforma)        |
| `BEDS_SIMULATOR_SEED`      | `42` (opcional, para fallas reproducibles) |
| `BEDS_SIMULATOR_FAST_MODE` | `true` (recomendado para demo ágil)        |

## 5. Health checks y Swagger

- **Health check de `vitalflow-api`:** `GET /api/health` (espera HTTP `200`, `status: "ok"`, `database: "up"`).
- **Swagger UI:** `GET /docs`.
- **Health check de `beds-simulator`:** `GET /health` (espera HTTP `200`).

## 6. Controles de seguridad para una demo pública (si se autoriza)

1. Usar **exclusivamente datos 100 % ficticios**; nunca cargar archivos oficiales ni datos reales de pacientes en un entorno público.
2. Mantener PostgreSQL accesible **solo por red privada** (sin puerto público).
3. Aplicar límites de tasa / tamaño de body si se llegan a habilitar endpoints de escritura HTTP.
4. No exponer claves ni tokens en logs (`nestjs-pino` ya redacta `authorization` y `cookie`).
5. **Desmontar el proyecto** inmediatamente tras finalizar el período de evaluación del jurado para eliminar exposición y costos.
