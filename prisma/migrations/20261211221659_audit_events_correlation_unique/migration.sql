-- DropIndex
DROP INDEX "audit_events_correlation_id_idx";

-- CreateIndex
CREATE UNIQUE INDEX "audit_events_correlation_id_action_type_key" ON "audit_events"("correlation_id", "action_type");

