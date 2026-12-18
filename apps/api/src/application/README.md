# Capa de aplicación

Los casos de uso y servicios de aplicación orquestan la lógica de dominio a través de puertos.

**Estado (VF-002):** puertos definidos en `ports/` (reloj, eventos procesados, episodios, auditoría, unidad de trabajo, camas). Casos de uso (VF-003): `events/` — procesamiento de un evento, ingestión secuencial de un stream JSONL y procesamiento histórico de un archivo finito en orden cronológico con evidencia (Q15). `queue/` (VF-006): consulta de la cola de espera. Otros casos de uso llegan con VF-004+; los adaptadores implementan los puertos bajo `adapters/` e `infrastructure/`.
