-- VF-012: consultas de la bitácora de decisiones por paciente y por tipo, en orden de registro.
-- Solo índices: no modifica datos existentes.

-- CreateIndex
CREATE INDEX "audit_entries_patient_id_sequence_idx" ON "audit_entries"("patient_id", "sequence");

-- CreateIndex
CREATE INDEX "audit_entries_kind_sequence_idx" ON "audit_entries"("kind", "sequence");
