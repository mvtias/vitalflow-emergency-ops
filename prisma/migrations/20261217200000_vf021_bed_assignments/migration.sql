-- VF-021: estado persistido de asignación de box (R6, Q37).
-- Migración incremental sobre 20261217150000_vf012_audit_trail_indexes; solo crea objetos nuevos.
-- Las restricciones CHECK son estructurales; la transición la decide el dominio
-- (`applyConnectorOutcome`, `reconcilePendingAssignment`).

-- CreateEnum
CREATE TYPE "bed_assignment_status" AS ENUM ('ASSIGNED', 'PENDING_BOX');

-- CreateTable
CREATE TABLE "bed_assignments" (
    "patient_id" VARCHAR(64) NOT NULL,
    "status" "bed_assignment_status" NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "box" VARCHAR(64),
    "attempts" INTEGER NOT NULL,
    "last_failure" VARCHAR(32),
    "source" VARCHAR(32) NOT NULL,
    "updated_at" TIMESTAMP(0) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "bed_assignments_pkey" PRIMARY KEY ("patient_id"),
    -- ClinicalTime tiene precisión de minuto (ADR-005).
    CONSTRAINT "bed_assignments_minute_check" CHECK (date_trunc('minute', "updated_at") = "updated_at"),
    CONSTRAINT "bed_assignments_attempts_check" CHECK ("attempts" >= 1 AND "version" >= 1),
    CONSTRAINT "bed_assignments_source_check" CHECK ("source" IN ('CONNECTOR', 'RECONCILIATION')),
    -- Asignado ⇒ box y sin falla; pendiente ⇒ sin box y con la causa de la última falla.
    CONSTRAINT "bed_assignments_status_check" CHECK (
        ("status" = 'ASSIGNED' AND "box" IS NOT NULL AND "last_failure" IS NULL)
        OR (
            "status" = 'PENDING_BOX' AND "box" IS NULL
            -- IS NOT NULL explícito: `NULL IN (...)` no rechaza la fila.
            AND "last_failure" IS NOT NULL
            AND "last_failure" IN ('UNAVAILABLE', 'TIMEOUT', 'TRANSPORT_ERROR')
        )
    )
);

-- CreateIndex
CREATE INDEX "bed_assignments_status_patient_id_idx" ON "bed_assignments"("status", "patient_id");
