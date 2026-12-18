-- VF-008: alertas de saturación persistidas (solo inserción).
-- Migración incremental sobre 20261216180000_vf005_patient_episodes_audit; solo crea objetos nuevos.
-- Las restricciones CHECK son estructurales; la regla (umbral, enfriamiento, categoría efectiva)
-- la decide el dominio (`evaluateSaturation`).

-- CreateTable
CREATE TABLE "saturation_alerts" (
    "sequence" BIGSERIAL NOT NULL,
    "at" TIMESTAMP(0) NOT NULL,
    "category" SMALLINT NOT NULL,
    "waiting_count" INTEGER NOT NULL,
    "threshold" INTEGER NOT NULL,
    "cooldown_minutes" INTEGER NOT NULL,
    "patient_ids" JSONB NOT NULL,
    "reason" TEXT NOT NULL,

    CONSTRAINT "saturation_alerts_pkey" PRIMARY KEY ("sequence"),
    -- ClinicalTime tiene precisión de minuto (ADR-005).
    CONSTRAINT "saturation_alerts_minute_check" CHECK (date_trunc('minute', "at") = "at"),
    CONSTRAINT "saturation_alerts_category_check" CHECK ("category" BETWEEN 1 AND 5),
    -- Una alerta solo existe si el conteo alcanzó el umbral.
    CONSTRAINT "saturation_alerts_count_check" CHECK (
        "threshold" >= 1 AND "waiting_count" >= "threshold" AND "cooldown_minutes" >= 0
    ),
    -- La evidencia lista exactamente a los pacientes contados.
    CONSTRAINT "saturation_alerts_patients_check" CHECK (
        jsonb_typeof("patient_ids") = 'array'
        AND jsonb_array_length("patient_ids") = "waiting_count"
    )
);

-- CreateIndex
CREATE UNIQUE INDEX "saturation_alerts_at_key" ON "saturation_alerts"("at");
