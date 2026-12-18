# ADR-004 — Ejecución local sin servicios cloud

## Estado

Aceptado

## Contexto

El desafío favorece soluciones reproducibles y ejecutables en local. El amarre a la nube dificultaría la evaluación y demos offline.

## Decisión

- Ejecutar el stack con **Docker Compose** (API + PostgreSQL) y scripts npm
- **No** exigir AWS u otros servicios cloud para la operación central
- **No** llamar APIs externas de IA en runtime
- Mantener CI en GitHub Actions con contenedor de servicio PostgreSQL

## Alternativas evaluadas

1. AWS obligatorio — desalinea evaluación offline.
2. Solo local + Compose (elegida).
3. PaaS gratuito — dependencia externa innecesaria.

## Ventajas / desventajas

- Ventajas: demos offline; CI simple.
- Desventajas: despliegue cloud queda como ejercicio futuro.

## Consecuencias

- Onboarding simple y demos offline
- Cualquier despliegue cloud opcional futuro permanece como preocupación de adaptador, no dependencia del núcleo
