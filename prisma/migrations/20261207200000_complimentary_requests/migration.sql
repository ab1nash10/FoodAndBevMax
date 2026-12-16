-- Complimentary meals sent for approval (the user, 2026-12-07): someone who may add one but not
-- approve it sends it here; an approver's approval bills it. A new table only. Safe to re-run.
-- One transaction: Prisma does not wrap a migration, and a half-run one blocks every later deploy.
BEGIN;

DO $$ BEGIN
  CREATE TYPE "ComplimentaryRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "complimentary_requests" (
    "id" UUID NOT NULL,
    "hospital_id" UUID NOT NULL,
    "counter_id" UUID NOT NULL,
    "client_order_id" TEXT NOT NULL,
    "till_id" UUID,
    "order" JSONB NOT NULL,
    "items" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "ComplimentaryRequestStatus" NOT NULL DEFAULT 'PENDING',
    "requested_by" UUID NOT NULL,
    "decided_by" UUID,
    "decided_at" TIMESTAMP(3),
    "reject_reason" TEXT,
    "order_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "complimentary_requests_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "complimentary_requests_counter_id_client_order_id_key"
  ON "complimentary_requests"("counter_id", "client_order_id");
CREATE INDEX IF NOT EXISTS "complimentary_requests_hospital_id_status_idx"
  ON "complimentary_requests"("hospital_id", "status");

COMMIT;
