CREATE TYPE "ReleaseStatus" AS ENUM ('DRAFT', 'READY', 'DEPLOYED', 'ROLLED_BACK');
CREATE TYPE "DeploymentStatus" AS ENUM ('PLANNED', 'DEPLOYED', 'FAILED', 'ROLLED_BACK');

CREATE TABLE "releases" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "version" TEXT NOT NULL,
    "notes" TEXT NOT NULL,
    "status" "ReleaseStatus" NOT NULL DEFAULT 'DRAFT',
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "releases_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "release_tasks" (
    "release_id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "release_tasks_pkey" PRIMARY KEY ("release_id", "task_id")
);

CREATE TABLE "release_defects" (
    "release_id" UUID NOT NULL,
    "defect_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "release_defects_pkey" PRIMARY KEY ("release_id", "defect_id")
);

CREATE TABLE "release_evidence" (
    "id" UUID NOT NULL,
    "release_id" UUID NOT NULL,
    "test_result_id" UUID NOT NULL,
    "evidence_key" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "release_evidence_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "release_approvals" (
    "release_id" UUID NOT NULL,
    "quality_approval_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "release_approvals_pkey" PRIMARY KEY ("release_id", "quality_approval_id")
);

CREATE TABLE "deployments" (
    "id" UUID NOT NULL,
    "release_id" UUID NOT NULL,
    "environment" TEXT NOT NULL,
    "status" "DeploymentStatus" NOT NULL DEFAULT 'PLANNED',
    "deployed_at" TIMESTAMPTZ(6),
    "deployed_by" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "deployments_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "deployment_rollbacks" (
    "id" UUID NOT NULL,
    "deployment_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "rolled_back_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rolled_back_by" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "deployment_rollbacks_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "releases_product_id_version_key"
    ON "releases"("product_id", "version");
CREATE INDEX "releases_product_id_deleted_at_created_at_idx"
    ON "releases"("product_id", "deleted_at", "created_at");
CREATE UNIQUE INDEX "release_evidence_release_id_test_result_id_evidence_key_key"
    ON "release_evidence"("release_id", "test_result_id", "evidence_key");
CREATE INDEX "release_evidence_release_id_test_result_id_idx"
    ON "release_evidence"("release_id", "test_result_id");
CREATE INDEX "deployments_release_id_created_at_idx"
    ON "deployments"("release_id", "created_at");
CREATE UNIQUE INDEX "deployment_rollbacks_deployment_id_key"
    ON "deployment_rollbacks"("deployment_id");

ALTER TABLE "releases"
    ADD CONSTRAINT "releases_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "products"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "releases"
    ADD CONSTRAINT "releases_created_by_fkey"
    FOREIGN KEY ("created_by") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "release_tasks"
    ADD CONSTRAINT "release_tasks_release_id_fkey"
    FOREIGN KEY ("release_id") REFERENCES "releases"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "release_tasks"
    ADD CONSTRAINT "release_tasks_task_id_fkey"
    FOREIGN KEY ("task_id") REFERENCES "tasks"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "release_tasks"
    ADD CONSTRAINT "release_tasks_created_by_fkey"
    FOREIGN KEY ("created_by") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "release_defects"
    ADD CONSTRAINT "release_defects_release_id_fkey"
    FOREIGN KEY ("release_id") REFERENCES "releases"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "release_defects"
    ADD CONSTRAINT "release_defects_defect_id_fkey"
    FOREIGN KEY ("defect_id") REFERENCES "qa_defects"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "release_defects"
    ADD CONSTRAINT "release_defects_created_by_fkey"
    FOREIGN KEY ("created_by") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "release_evidence"
    ADD CONSTRAINT "release_evidence_release_id_fkey"
    FOREIGN KEY ("release_id") REFERENCES "releases"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "release_evidence"
    ADD CONSTRAINT "release_evidence_test_result_id_fkey"
    FOREIGN KEY ("test_result_id") REFERENCES "qa_test_results"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "release_evidence"
    ADD CONSTRAINT "release_evidence_created_by_fkey"
    FOREIGN KEY ("created_by") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "release_approvals"
    ADD CONSTRAINT "release_approvals_release_id_fkey"
    FOREIGN KEY ("release_id") REFERENCES "releases"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "release_approvals"
    ADD CONSTRAINT "release_approvals_quality_approval_id_fkey"
    FOREIGN KEY ("quality_approval_id") REFERENCES "qa_quality_approvals"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "release_approvals"
    ADD CONSTRAINT "release_approvals_created_by_fkey"
    FOREIGN KEY ("created_by") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "deployments"
    ADD CONSTRAINT "deployments_release_id_fkey"
    FOREIGN KEY ("release_id") REFERENCES "releases"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "deployments"
    ADD CONSTRAINT "deployments_created_by_fkey"
    FOREIGN KEY ("created_by") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "deployments"
    ADD CONSTRAINT "deployments_deployed_by_fkey"
    FOREIGN KEY ("deployed_by") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "deployment_rollbacks"
    ADD CONSTRAINT "deployment_rollbacks_deployment_id_fkey"
    FOREIGN KEY ("deployment_id") REFERENCES "deployments"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "deployment_rollbacks"
    ADD CONSTRAINT "deployment_rollbacks_created_by_fkey"
    FOREIGN KEY ("created_by") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "deployment_rollbacks"
    ADD CONSTRAINT "deployment_rollbacks_rolled_back_by_fkey"
    FOREIGN KEY ("rolled_back_by") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
