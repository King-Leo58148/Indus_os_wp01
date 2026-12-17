-- CreateEnum
CREATE TYPE "TransitionKind" AS ENUM ('transition', 'cancel', 'reopen');

-- CreateTable
CREATE TABLE "transition_rules" (
    "id" UUID NOT NULL,
    "workflow_id" UUID NOT NULL,
    "from_status_id" UUID NOT NULL,
    "to_status_id" UUID NOT NULL,
    "kind" "TransitionKind" NOT NULL DEFAULT 'transition',
    "required_permission" TEXT,
    "requires_reason" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transition_rules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "transition_rules_workflow_id_from_status_id_to_status_id_key" ON "transition_rules"("workflow_id", "from_status_id", "to_status_id");

-- AddForeignKey
ALTER TABLE "transition_rules" ADD CONSTRAINT "transition_rules_workflow_id_fkey" FOREIGN KEY ("workflow_id") REFERENCES "workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transition_rules" ADD CONSTRAINT "transition_rules_from_status_id_fkey" FOREIGN KEY ("from_status_id") REFERENCES "statuses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transition_rules" ADD CONSTRAINT "transition_rules_to_status_id_fkey" FOREIGN KEY ("to_status_id") REFERENCES "statuses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

