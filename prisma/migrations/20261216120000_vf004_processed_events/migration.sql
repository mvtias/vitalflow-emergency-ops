-- VF-004: registro persistente de eventos procesados (idempotencia por event_id).
-- Migración incremental sobre 20260316180000_init_foundation; solo crea objetos nuevos.

-- CreateEnum
CREATE TYPE "processed_event_outcome" AS ENUM ('ACCEPTED', 'REJECTED');

-- CreateTable
CREATE TABLE "processed_events" (
    "event_id" VARCHAR(64) NOT NULL,
    "patient_id" VARCHAR(64) NOT NULL,
    "occurred_at" TIMESTAMP(0) NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "outcome" "processed_event_outcome" NOT NULL,
    "rejection_code" VARCHAR(64),

    -- Restricción única real: garantiza la idempotencia en la base de datos.
    CONSTRAINT "processed_events_pkey" PRIMARY KEY ("event_id"),
    -- ClinicalTime tiene precisión de minuto (ADR-005).
    CONSTRAINT "processed_events_occurred_at_minute_check"
        CHECK (date_trunc('minute', "occurred_at") = "occurred_at"),
    -- Solo un evento rechazado lleva código de rechazo.
    CONSTRAINT "processed_events_rejection_code_check"
        CHECK (("outcome" = 'ACCEPTED' AND "rejection_code" IS NULL)
            OR ("outcome" = 'REJECTED' AND "rejection_code" IS NOT NULL))
);
