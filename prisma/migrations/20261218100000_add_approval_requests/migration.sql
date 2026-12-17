-- CreateEnum
CREATE TYPE "TaskApprovalStatus" AS ENUM ('pending', 'approved', 'rejected', 'changes_requested', 'cancelled');

-- CreateTable
CREATE TABLE "approval_requests" (
    "id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "requested_by" UUID NOT NULL,
    "approver_id" UUID NOT NULL,
    "status" "TaskApprovalStatus" NOT NULL DEFAULT 'pending',
    "due_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "approval_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "approval_requests_task_id_created_at_idx" ON "approval_requests"("task_id", "created_at");

-- CreateIndex
CREATE INDEX "approval_requests_approver_id_status_idx" ON "approval_requests"("approver_id", "status");

-- AddForeignKey
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
