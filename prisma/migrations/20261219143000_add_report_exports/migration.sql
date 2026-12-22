CREATE TYPE "ReportExportStatus" AS ENUM ('PENDING', 'COMPLETED', 'FAILED');
CREATE TYPE "ReportExportFormat" AS ENUM ('CSV', 'PDF');
CREATE TYPE "ReportExportType" AS ENUM ('PROJECTS', 'EMPLOYEES', 'DIVISIONS', 'QA');

CREATE TABLE "report_exports" (
    "id" UUID NOT NULL,
    "requested_by" UUID NOT NULL,
    "report_type" "ReportExportType" NOT NULL,
    "format" "ReportExportFormat" NOT NULL,
    "status" "ReportExportStatus" NOT NULL DEFAULT 'PENDING',
    "filters_json" JSONB NOT NULL,
    "storage_key" TEXT,
    "error_message" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "report_exports_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "report_exports_completed_check"
        CHECK (
            ("status" = 'COMPLETED' AND "storage_key" IS NOT NULL AND "error_message" IS NULL)
            OR ("status" = 'FAILED' AND "storage_key" IS NULL AND "error_message" IS NOT NULL)
            OR ("status" = 'PENDING' AND "storage_key" IS NULL AND "error_message" IS NULL)
        )
);

CREATE INDEX "report_exports_requested_by_created_at_idx"
    ON "report_exports"("requested_by", "created_at" DESC);
CREATE INDEX "report_exports_status_created_at_idx"
    ON "report_exports"("status", "created_at");

ALTER TABLE "report_exports"
    ADD CONSTRAINT "report_exports_requested_by_fkey"
    FOREIGN KEY ("requested_by") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
