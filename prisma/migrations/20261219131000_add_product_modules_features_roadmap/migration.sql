CREATE TABLE "product_modules" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "product_modules_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "product_features" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "module_id" UUID,
    "reference" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "priority" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "product_features_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "product_feature_dependencies" (
    "product_id" UUID NOT NULL,
    "feature_id" UUID NOT NULL,
    "depends_on_feature_id" UUID NOT NULL,

    CONSTRAINT "product_feature_dependencies_pkey"
        PRIMARY KEY ("product_id", "feature_id", "depends_on_feature_id"),
    CONSTRAINT "product_feature_dependencies_no_self_dependency"
        CHECK ("feature_id" <> "depends_on_feature_id")
);

CREATE TABLE "product_roadmaps" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "feature_id" UUID NOT NULL,
    "target_release" TEXT NOT NULL,
    "milestone" TEXT NOT NULL,
    "planned_start_at" TIMESTAMPTZ(6),
    "planned_end_at" TIMESTAMPTZ(6),
    "actual_start_at" TIMESTAMPTZ(6),
    "actual_end_at" TIMESTAMPTZ(6),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "product_roadmaps_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "product_roadmaps_planned_dates_check"
        CHECK ("planned_start_at" IS NULL OR "planned_end_at" IS NULL OR "planned_start_at" <= "planned_end_at"),
    CONSTRAINT "product_roadmaps_actual_dates_check"
        CHECK ("actual_start_at" IS NULL OR "actual_end_at" IS NULL OR "actual_start_at" <= "actual_end_at")
);

CREATE UNIQUE INDEX "product_modules_product_id_key_key" ON "product_modules"("product_id", "key");
CREATE UNIQUE INDEX "product_modules_product_id_id_key" ON "product_modules"("product_id", "id");
CREATE INDEX "product_modules_product_id_deleted_at_position_id_idx"
    ON "product_modules"("product_id", "deleted_at", "position", "id");

CREATE UNIQUE INDEX "product_features_product_id_reference_key"
    ON "product_features"("product_id", "reference");
CREATE UNIQUE INDEX "product_features_product_id_id_key" ON "product_features"("product_id", "id");
CREATE INDEX "product_features_product_id_deleted_at_created_at_id_idx"
    ON "product_features"("product_id", "deleted_at", "created_at", "id");
CREATE INDEX "product_features_product_id_module_id_deleted_at_idx"
    ON "product_features"("product_id", "module_id", "deleted_at");

CREATE INDEX "product_feature_dependencies_product_id_depends_on_feature__idx"
    ON "product_feature_dependencies"("product_id", "depends_on_feature_id");

CREATE UNIQUE INDEX "product_roadmaps_product_id_feature_id_key"
    ON "product_roadmaps"("product_id", "feature_id");
CREATE INDEX "product_roadmaps_product_id_deleted_at_planned_end_at_id_idx"
    ON "product_roadmaps"("product_id", "deleted_at", "planned_end_at", "id");
CREATE INDEX "product_roadmaps_product_id_target_release_milestone_idx"
    ON "product_roadmaps"("product_id", "target_release", "milestone");

ALTER TABLE "product_modules"
    ADD CONSTRAINT "product_modules_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "products"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_modules"
    ADD CONSTRAINT "product_modules_created_by_fkey"
    FOREIGN KEY ("created_by") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "product_features"
    ADD CONSTRAINT "product_features_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "products"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_features"
    ADD CONSTRAINT "product_features_module_id_fkey"
    FOREIGN KEY ("module_id") REFERENCES "product_modules"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_features"
    ADD CONSTRAINT "product_features_created_by_fkey"
    FOREIGN KEY ("created_by") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "product_feature_dependencies"
    ADD CONSTRAINT "product_feature_dependencies_product_id_feature_id_fkey"
    FOREIGN KEY ("product_id", "feature_id") REFERENCES "product_features"("product_id", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_feature_dependencies"
    ADD CONSTRAINT "product_feature_dependencies_product_id_depends_on_feature_fkey"
    FOREIGN KEY ("product_id", "depends_on_feature_id") REFERENCES "product_features"("product_id", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "product_roadmaps"
    ADD CONSTRAINT "product_roadmaps_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "products"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_roadmaps"
    ADD CONSTRAINT "product_roadmaps_product_id_feature_id_fkey"
    FOREIGN KEY ("product_id", "feature_id") REFERENCES "product_features"("product_id", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_roadmaps"
    ADD CONSTRAINT "product_roadmaps_created_by_fkey"
    FOREIGN KEY ("created_by") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
