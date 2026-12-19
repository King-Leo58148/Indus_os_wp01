CREATE TABLE "github_webhook_deliveries" (
    "id" UUID NOT NULL,
    "delivery_id" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "repository_owner" TEXT NOT NULL,
    "repository_name" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "processed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "github_webhook_deliveries_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "github_pull_requests" (
    "id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "external_id" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "head_sha" TEXT NOT NULL,
    "base_branch" TEXT NOT NULL,
    "task_id" UUID,
    "payload" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "github_pull_requests_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "github_commits" (
    "id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "sha" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "task_id" UUID,
    "payload" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "github_commits_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "github_webhook_deliveries_delivery_id_key"
    ON "github_webhook_deliveries"("delivery_id");
CREATE INDEX "github_webhook_deliveries_repository_owner_repository_name_processed_at_idx"
    ON "github_webhook_deliveries"("repository_owner", "repository_name", "processed_at");

CREATE UNIQUE INDEX "github_pull_requests_repository_id_external_id_key"
    ON "github_pull_requests"("repository_id", "external_id");
CREATE INDEX "github_pull_requests_repository_id_number_idx"
    ON "github_pull_requests"("repository_id", "number");
CREATE INDEX "github_pull_requests_task_id_updated_at_idx"
    ON "github_pull_requests"("task_id", "updated_at");

CREATE UNIQUE INDEX "github_commits_repository_id_sha_key"
    ON "github_commits"("repository_id", "sha");
CREATE INDEX "github_commits_task_id_created_at_idx"
    ON "github_commits"("task_id", "created_at");

ALTER TABLE "github_pull_requests"
    ADD CONSTRAINT "github_pull_requests_repository_id_fkey"
    FOREIGN KEY ("repository_id") REFERENCES "product_repositories"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "github_pull_requests"
    ADD CONSTRAINT "github_pull_requests_task_id_fkey"
    FOREIGN KEY ("task_id") REFERENCES "tasks"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "github_commits"
    ADD CONSTRAINT "github_commits_repository_id_fkey"
    FOREIGN KEY ("repository_id") REFERENCES "product_repositories"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "github_commits"
    ADD CONSTRAINT "github_commits_task_id_fkey"
    FOREIGN KEY ("task_id") REFERENCES "tasks"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
