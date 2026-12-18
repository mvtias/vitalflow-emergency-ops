-- VF-005: persistencia de episodios de pacientes y registro mínimo de auditoría.
-- Migración incremental sobre 20261216120000_vf004_processed_events; solo crea objetos nuevos.
-- Las restricciones CHECK son estructurales (rangos, precisión, completitud); las reglas del ciclo
-- de vida las valida el dominio al restaurar (`PatientEpisode.restore`), no se duplican aquí.

-- CreateEnum
CREATE TYPE "episode_status" AS ENUM ('AWAITING_TRIAGE', 'WAITING_CARE', 'IN_CARE', 'DISCHARGED', 'HOSPITALIZED');

-- CreateTable
CREATE TABLE "patient_episodes" (
    "patient_id" VARCHAR(64) NOT NULL,
    "status" "episode_status" NOT NULL,
    "arrived_at" TIMESTAMP(0) NOT NULL,
    "triaged_at" TIMESTAMP(0),
    "original_category" SMALLINT,
    "escalation_from_category" SMALLINT,
    "escalation_to_category" SMALLINT,
    "escalated_at" TIMESTAMP(0),
    "escalation_waiting_minutes" INTEGER,
    "escalation_threshold_minutes" INTEGER,
    "escalation_rule" VARCHAR(64),
    "escalation_reason" TEXT,
    "care_started_at" TIMESTAMP(0),
    "care_box" VARCHAR(64),
    "closed_at" TIMESTAMP(0),
    "version" INTEGER NOT NULL DEFAULT 1,

    -- Un episodio por paciente (ADR-005, Q8).
    CONSTRAINT "patient_episodes_pkey" PRIMARY KEY ("patient_id"),
    -- ClinicalTime tiene precisión de minuto (ADR-005).
    CONSTRAINT "patient_episodes_minute_check" CHECK (
        date_trunc('minute', "arrived_at") = "arrived_at"
        AND ("triaged_at" IS NULL OR date_trunc('minute', "triaged_at") = "triaged_at")
        AND ("escalated_at" IS NULL OR date_trunc('minute', "escalated_at") = "escalated_at")
        AND ("care_started_at" IS NULL OR date_trunc('minute', "care_started_at") = "care_started_at")
        AND ("closed_at" IS NULL OR date_trunc('minute', "closed_at") = "closed_at")
    ),
    -- Categorías de triage C1 a C5.
    CONSTRAINT "patient_episodes_category_check" CHECK (
        ("original_category" IS NULL OR "original_category" BETWEEN 1 AND 5)
        AND ("escalation_from_category" IS NULL OR "escalation_from_category" BETWEEN 1 AND 5)
        AND ("escalation_to_category" IS NULL OR "escalation_to_category" BETWEEN 1 AND 5)
    ),
    -- La evidencia de escalamiento existe completa o no existe.
    CONSTRAINT "patient_episodes_escalation_complete_check" CHECK (
        num_nulls("escalation_from_category", "escalation_to_category", "escalated_at",
                  "escalation_waiting_minutes", "escalation_threshold_minutes",
                  "escalation_rule", "escalation_reason") IN (0, 7)
    ),
    CONSTRAINT "patient_episodes_version_check" CHECK ("version" >= 1)
);

-- CreateTable
CREATE TABLE "audit_entries" (
    "sequence" BIGSERIAL NOT NULL,
    "kind" VARCHAR(64) NOT NULL,
    "at" TIMESTAMP(0) NOT NULL,
    "patient_id" VARCHAR(64),
    "event_id" VARCHAR(64),
    "reason" TEXT NOT NULL,
    "details" JSONB NOT NULL,

    CONSTRAINT "audit_entries_pkey" PRIMARY KEY ("sequence"),
    CONSTRAINT "audit_entries_at_minute_check" CHECK (date_trunc('minute', "at") = "at"),
    CONSTRAINT "audit_entries_details_object_check" CHECK (jsonb_typeof("details") = 'object')
);
