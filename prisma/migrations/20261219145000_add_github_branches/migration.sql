CREATE TABLE "github_branches" (
    "id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "head_sha" TEXT NOT NULL,
    "task_id" UUID,
    "payload" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "github_branches_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "github_branches_repository_id_name_key"
    ON "github_branches"("repository_id", "name");
CREATE INDEX "github_branches_task_id_updated_at_idx"
    ON "github_branches"("task_id", "updated_at");

ALTER TABLE "github_branches"
    ADD CONSTRAINT "github_branches_repository_id_fkey"
    FOREIGN KEY ("repository_id") REFERENCES "product_repositories"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "github_branches"
    ADD CONSTRAINT "github_branches_task_id_fkey"
    FOREIGN KEY ("task_id") REFERENCES "tasks"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
