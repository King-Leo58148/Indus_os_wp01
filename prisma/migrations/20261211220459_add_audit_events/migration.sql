-- CreateTable
CREATE TABLE "audit_events" (
    "id" UUID NOT NULL,
    "actor_id" UUID,
    "action_type" TEXT NOT NULL,
    "affected_entity" TEXT NOT NULL,
    "affected_record_id" TEXT NOT NULL,
    "previous_value" JSONB,
    "new_value" JSONB,
    "source_ip" TEXT,
    "session_id" UUID,
    "result" TEXT NOT NULL,
    "correlation_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "audit_events_affected_entity_affected_record_id_idx" ON "audit_events"("affected_entity", "affected_record_id");

-- CreateIndex
CREATE INDEX "audit_events_actor_id_idx" ON "audit_events"("actor_id");

-- CreateIndex
CREATE INDEX "audit_events_correlation_id_idx" ON "audit_events"("correlation_id");
