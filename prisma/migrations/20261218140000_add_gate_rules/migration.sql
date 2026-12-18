-- CreateTable
CREATE TABLE "gate_rules" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "task_type_id" UUID NOT NULL,
    "requires_qa" BOOLEAN NOT NULL DEFAULT false,
    "requires_review" BOOLEAN NOT NULL DEFAULT false,
    "requires_approval" BOOLEAN NOT NULL DEFAULT false,
    "approver_user_id" UUID,
    "approver_role" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "gate_rules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "gate_rules_project_id_task_type_id_key" ON "gate_rules"("project_id", "task_type_id");

-- AddForeignKey
ALTER TABLE "gate_rules" ADD CONSTRAINT "gate_rules_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gate_rules" ADD CONSTRAINT "gate_rules_task_type_id_fkey" FOREIGN KEY ("task_type_id") REFERENCES "task_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

