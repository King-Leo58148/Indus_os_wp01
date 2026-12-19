CREATE TABLE "product_specifications" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "objective" TEXT NOT NULL,
    "functional_requirements" TEXT[] NOT NULL,
    "non_functional_requirements" TEXT[] NOT NULL,
    "architecture_notes" TEXT,
    "api_requirements" TEXT[] NOT NULL,
    "data_requirements" TEXT[] NOT NULL,
    "security_requirements" TEXT[] NOT NULL,
    "acceptance_criteria" TEXT[] NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "previous_version_id" UUID,
    "review_state" TEXT NOT NULL DEFAULT 'DRAFT',
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "product_specifications_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "product_specifications_version_check" CHECK ("version" >= 1)
);

CREATE TABLE "product_repositories" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "repository_url" TEXT NOT NULL,
    "repository_owner" TEXT NOT NULL,
    "repository_name" TEXT NOT NULL,
    "default_branch" TEXT NOT NULL,
    "integration_status" TEXT NOT NULL DEFAULT 'REGISTERED',
    "last_synced_at" TIMESTAMPTZ(6),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "product_repositories_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "product_specifications_product_id_reference_version_key"
    ON "product_specifications"("product_id", "reference", "version");
CREATE INDEX "product_specifications_product_id_reference_version_idx"
    ON "product_specifications"("product_id", "reference", "version" DESC);
CREATE INDEX "product_specifications_product_id_deleted_at_created_at_idx"
    ON "product_specifications"("product_id", "deleted_at", "created_at");

CREATE UNIQUE INDEX "product_repositories_product_id_repository_url_key"
    ON "product_repositories"("product_id", "repository_url");
CREATE INDEX "product_repositories_product_id_deleted_at_created_at_idx"
    ON "product_repositories"("product_id", "deleted_at", "created_at");

ALTER TABLE "product_specifications"
    ADD CONSTRAINT "product_specifications_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "products"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_specifications"
    ADD CONSTRAINT "product_specifications_previous_version_id_fkey"
    FOREIGN KEY ("previous_version_id") REFERENCES "product_specifications"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_specifications"
    ADD CONSTRAINT "product_specifications_created_by_fkey"
    FOREIGN KEY ("created_by") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "product_repositories"
    ADD CONSTRAINT "product_repositories_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "products"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_repositories"
    ADD CONSTRAINT "product_repositories_created_by_fkey"
    FOREIGN KEY ("created_by") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
