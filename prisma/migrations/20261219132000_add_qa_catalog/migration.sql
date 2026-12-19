CREATE TYPE "QaPlanStatus" AS ENUM ('DRAFT', 'ACTIVE', 'ARCHIVED');
CREATE TYPE "QaRunStatus" AS ENUM ('PLANNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');
CREATE TYPE "QaResultStatus" AS ENUM ('PASS', 'FAIL', 'BLOCKED');
CREATE TYPE "QaDefectSeverity" AS ENUM ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW');
CREATE TYPE "QaDefectPriority" AS ENUM ('URGENT', 'HIGH', 'NORMAL', 'LOW');
CREATE TYPE "QaDefectStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'RETEST', 'RESOLVED', 'CLOSED');
CREATE TYPE "QaRetestOutcome" AS ENUM ('PASS', 'FAIL', 'BLOCKED');
CREATE TYPE "QaRecommendation" AS ENUM ('PASS', 'FAIL', 'BLOCKED');
CREATE TYPE "QaApprovalDecision" AS ENUM ('APPROVED', 'REJECTED', 'CHANGES_REQUESTED');

CREATE TABLE "qa_test_plans" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "objectives" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "entry_criteria" TEXT,
    "exit_criteria" TEXT,
    "scheduled_start" TIMESTAMPTZ(6),
    "scheduled_end" TIMESTAMPTZ(6),
    "status" "QaPlanStatus" NOT NULL DEFAULT 'DRAFT',
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "qa_test_plans_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "qa_test_plans_schedule_check"
        CHECK ("scheduled_start" IS NULL OR "scheduled_end" IS NULL OR "scheduled_start" <= "scheduled_end")
);

CREATE TABLE "qa_test_cases" (
    "id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "objective" TEXT NOT NULL,
    "preconditions" TEXT,
    "steps" JSONB NOT NULL,
    "expected_result" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "qa_test_cases_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "qa_test_runs" (
    "id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "status" "QaRunStatus" NOT NULL DEFAULT 'PLANNED',
    "started_at" TIMESTAMPTZ(6),
    "completed_at" TIMESTAMPTZ(6),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "qa_test_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "qa_test_runs_timing_check"
        CHECK ("started_at" IS NULL OR "completed_at" IS NULL OR "started_at" <= "completed_at")
);

CREATE TABLE "qa_test_results" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "status" "QaResultStatus" NOT NULL,
    "actual_result" TEXT NOT NULL,
    "tester_id" UUID NOT NULL,
    "completed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "qa_test_results_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "qa_test_evidence" (
    "id" UUID NOT NULL,
    "result_id" UUID NOT NULL,
    "storage_key" TEXT NOT NULL,
    "original_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "qa_test_evidence_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "qa_test_evidence_size_check" CHECK ("size_bytes" >= 0)
);

CREATE TABLE "qa_defects" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "task_id" UUID,
    "test_result_id" UUID,
    "reference" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "reproduction" TEXT,
    "expected_actual" TEXT,
    "severity" "QaDefectSeverity" NOT NULL,
    "priority" "QaDefectPriority" NOT NULL,
    "status" "QaDefectStatus" NOT NULL DEFAULT 'OPEN',
    "assignee_id" UUID,
    "fix_version" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "qa_defects_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "qa_defect_retests" (
    "id" UUID NOT NULL,
    "defect_id" UUID NOT NULL,
    "test_result_id" UUID,
    "outcome" "QaRetestOutcome" NOT NULL,
    "notes" TEXT,
    "evidence_refs" TEXT[] NOT NULL,
    "retested_by" UUID NOT NULL,
    "retested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "qa_defect_retests_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "qa_quality_approvals" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "recommendation" "QaRecommendation" NOT NULL,
    "decision" "QaApprovalDecision" NOT NULL,
    "evidence_json" JSONB NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "qa_quality_approvals_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "qa_test_plans_product_id_reference_key"
    ON "qa_test_plans"("product_id", "reference");
CREATE INDEX "qa_test_plans_product_id_project_id_deleted_at_created_at_idx"
    ON "qa_test_plans"("product_id", "project_id", "deleted_at", "created_at");
CREATE UNIQUE INDEX "qa_test_cases_plan_id_reference_key"
    ON "qa_test_cases"("plan_id", "reference");
CREATE INDEX "qa_test_cases_plan_id_deleted_at_created_at_idx"
    ON "qa_test_cases"("plan_id", "deleted_at", "created_at");
CREATE INDEX "qa_test_runs_plan_id_deleted_at_created_at_idx"
    ON "qa_test_runs"("plan_id", "deleted_at", "created_at");
CREATE INDEX "qa_test_runs_task_id_created_at_idx"
    ON "qa_test_runs"("task_id", "created_at");
CREATE UNIQUE INDEX "qa_test_results_run_id_case_id_key"
    ON "qa_test_results"("run_id", "case_id");
CREATE INDEX "qa_test_results_run_id_completed_at_idx"
    ON "qa_test_results"("run_id", "completed_at");
CREATE INDEX "qa_test_evidence_result_id_deleted_at_created_at_idx"
    ON "qa_test_evidence"("result_id", "deleted_at", "created_at");
CREATE UNIQUE INDEX "qa_defects_product_id_reference_key"
    ON "qa_defects"("product_id", "reference");
CREATE INDEX "qa_defects_product_id_project_id_status_severity_idx"
    ON "qa_defects"("product_id", "project_id", "status", "severity");
CREATE INDEX "qa_defects_assignee_id_status_idx"
    ON "qa_defects"("assignee_id", "status");
CREATE INDEX "qa_defect_retests_defect_id_retested_at_idx"
    ON "qa_defect_retests"("defect_id", "retested_at");
CREATE INDEX "qa_quality_approvals_product_id_task_id_created_at_idx"
    ON "qa_quality_approvals"("product_id", "task_id", "created_at");

ALTER TABLE "qa_test_plans"
    ADD CONSTRAINT "qa_test_plans_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "qa_test_plans"
    ADD CONSTRAINT "qa_test_plans_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "qa_test_plans"
    ADD CONSTRAINT "qa_test_plans_created_by_fkey"
    FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "qa_test_cases"
    ADD CONSTRAINT "qa_test_cases_plan_id_fkey"
    FOREIGN KEY ("plan_id") REFERENCES "qa_test_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "qa_test_cases"
    ADD CONSTRAINT "qa_test_cases_created_by_fkey"
    FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "qa_test_runs"
    ADD CONSTRAINT "qa_test_runs_plan_id_fkey"
    FOREIGN KEY ("plan_id") REFERENCES "qa_test_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "qa_test_runs"
    ADD CONSTRAINT "qa_test_runs_task_id_fkey"
    FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "qa_test_runs"
    ADD CONSTRAINT "qa_test_runs_created_by_fkey"
    FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "qa_test_results"
    ADD CONSTRAINT "qa_test_results_run_id_fkey"
    FOREIGN KEY ("run_id") REFERENCES "qa_test_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "qa_test_results"
    ADD CONSTRAINT "qa_test_results_case_id_fkey"
    FOREIGN KEY ("case_id") REFERENCES "qa_test_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "qa_test_results"
    ADD CONSTRAINT "qa_test_results_created_by_fkey"
    FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "qa_test_results"
    ADD CONSTRAINT "qa_test_results_tester_id_fkey"
    FOREIGN KEY ("tester_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "qa_test_evidence"
    ADD CONSTRAINT "qa_test_evidence_result_id_fkey"
    FOREIGN KEY ("result_id") REFERENCES "qa_test_results"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "qa_test_evidence"
    ADD CONSTRAINT "qa_test_evidence_created_by_fkey"
    FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "qa_defects"
    ADD CONSTRAINT "qa_defects_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "qa_defects"
    ADD CONSTRAINT "qa_defects_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "qa_defects"
    ADD CONSTRAINT "qa_defects_task_id_fkey"
    FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "qa_defects"
    ADD CONSTRAINT "qa_defects_test_result_id_fkey"
    FOREIGN KEY ("test_result_id") REFERENCES "qa_test_results"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "qa_defects"
    ADD CONSTRAINT "qa_defects_created_by_fkey"
    FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "qa_defects"
    ADD CONSTRAINT "qa_defects_assignee_id_fkey"
    FOREIGN KEY ("assignee_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "qa_defect_retests"
    ADD CONSTRAINT "qa_defect_retests_defect_id_fkey"
    FOREIGN KEY ("defect_id") REFERENCES "qa_defects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "qa_defect_retests"
    ADD CONSTRAINT "qa_defect_retests_test_result_id_fkey"
    FOREIGN KEY ("test_result_id") REFERENCES "qa_test_results"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "qa_defect_retests"
    ADD CONSTRAINT "qa_defect_retests_created_by_fkey"
    FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "qa_defect_retests"
    ADD CONSTRAINT "qa_defect_retests_retested_by_fkey"
    FOREIGN KEY ("retested_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "qa_quality_approvals"
    ADD CONSTRAINT "qa_quality_approvals_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "qa_quality_approvals"
    ADD CONSTRAINT "qa_quality_approvals_task_id_fkey"
    FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "qa_quality_approvals"
    ADD CONSTRAINT "qa_quality_approvals_created_by_fkey"
    FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
