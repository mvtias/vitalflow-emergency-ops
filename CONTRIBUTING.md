# Guía de contribución

## Ramas

| Patrón      | Propósito              |
| ----------- | ---------------------- |
| `main`      | Versiones estables     |
| `develop`   | Integración            |
| `feature/*` | Nueva capacidad        |
| `fix/*`     | Corrección             |
| `test/*`    | Pruebas adicionales    |
| `docs/*`    | Documentación          |
| `release/*` | Preparación de entrega |

## Commits

Usar [Conventional Commits](https://www.conventionalcommits.org/) (tipos en inglés):

- `chore: initialize project foundation`
- `feat(events): implement event processor`
- `feat(queue): implement priority engine`
- `test(resilience): validate integration failures`
- `docs: update architecture decisions`

## Pull requests

1. Ramificar desde `develop` (salvo hotfixes)
2. Mantener el alcance alineado con un issue VF
3. Asegurar CI en verde
4. No versionar payloads de `data/official/**` ni `docs/local/**`
5. Actualizar `docs/requirements-matrix.md` y `docs/ai-usage.md` cuando corresponda

## Verificaciones locales

```bash
npm ci
npm run format:check
npm run lint
npm run typecheck
npm run build
npm test
```

## Agentes

Seguir `AGENTS.md` y `docs/handoff-to-claude.md`.

## Definition of Ready / Done

Ver definiciones canónicas en `AGENTS.md` (evitar duplicar reglas contradictorias).

## Flujo con agentes de IA

1. Seleccionar issue VF con DoR cumplido.
2. Crear rama `feature/VF-00X-...` desde `develop`.
3. Implementar solo el alcance; validar con pruebas reales.
4. Actualizar matriz + `docs/ai-usage.md`.
5. Abrir PR hacia `develop`; esperar CI verde y revisión humana.
6. No merge automático; no trabajar dos agentes en la misma rama.
