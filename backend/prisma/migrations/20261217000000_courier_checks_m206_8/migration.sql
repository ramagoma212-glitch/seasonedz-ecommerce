-- Milestone 206.8: tracking webhook observe-only mode and receipt log (additive only)

-- AlterTable
ALTER TABLE "CourierSettings" ADD COLUMN     "trackingSyncObserveOnly" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "CourierWebhookReceipt" (
    "id" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "outcome" TEXT NOT NULL,
    "observeOnly" BOOLEAN NOT NULL,
    "rawStatus" TEXT,
    "references" TEXT,
    "orderNumber" TEXT,
    "payloadShape" TEXT,

    CONSTRAINT "CourierWebhookReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CourierWebhookReceipt_receivedAt_idx" ON "CourierWebhookReceipt"("receivedAt");

-- Same lockdown as the other courier tables: only the backend's own
-- connection reads and writes webhook receipts.
ALTER TABLE "CourierWebhookReceipt" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "CourierWebhookReceipt" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "CourierWebhookReceipt" FROM authenticated;
  END IF;
END $$;
