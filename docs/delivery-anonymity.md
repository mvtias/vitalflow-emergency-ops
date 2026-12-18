# Procedimiento de entrega anónima

Procedimiento reproducible para un paquete de entrega futuro. **No ejecutar la publicación anónima en esta fase.**

## Objetivos

- Excluir credenciales y `.env`.
- Excluir configuraciones personales (IDE, historial local).
- Incluir solo archivos autorizados por las bases del desafío.
- Permitir ejecución con instrucciones del README.
- Respetar anonimato y propiedad intelectual.
- Sin rutas absolutas personales.

## Checklist previo

1. Confirmar con bases oficiales si `data/official/` puede incluirse.
2. Si no: entregar código + instrucciones para que el evaluador aporte los oficiales, o un paquete local separado fuera de GitHub público.
3. Verificar `git ls-files` sin secretos ni PII.
4. Generar artefacto desde un checkout limpio (`git archive` o zip de worktree limpio).
5. Calcular SHA-256 del paquete y guardarlo en evidencia local.
6. No reescribir historial Git ni falsificar identidad de autores.
7. Mantener el remoto **privado** mientras no se indique lo contrario.

## Contenido típico del paquete (cuando se autorice)

- Código fuente y lockfile
- Docs versionadas
- Docker Compose / Dockerfile
- Instrucciones README
- Pruebas ejecutables sin oficiales
- (Opcional, si se autoriza) oficiales + pruebas de aceptación

## Exclusiones permanentes

- `.env`, claves, tokens
- `docs/local/` si contiene material restringido o identidad
- `node_modules/`, `dist/`, `coverage/`
- Metadatos locales de IDE

## Integridad

Documentar algoritmo (SHA-256) y fecha del artefacto en el informe de entrega local, no en el remoto si compromete anonimato.
