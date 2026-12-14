-- Milestone 208: order traffic source (consented visitors only) and manual
-- advertising spend. Additive only: two new tables, nothing changed or dropped.

-- CreateTable
CREATE TABLE "OrderAttribution" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "source" TEXT,
    "medium" TEXT,
    "campaign" TEXT,
    "content" TEXT,
    "term" TEXT,
    "referrerHost" TEXT,
    "landingPath" TEXT,
    "hasGclid" BOOLEAN NOT NULL DEFAULT false,
    "hasFbclid" BOOLEAN NOT NULL DEFAULT false,
    "visitedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderAttribution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketingSpend" (
    "id" TEXT NOT NULL,
    "spendDate" DATE NOT NULL,
    "platform" TEXT NOT NULL,
    "campaign" TEXT,
    "amount" DECIMAL(10,2) NOT NULL,
    "notes" TEXT,
    "createdByAdminEmail" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketingSpend_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OrderAttribution_orderId_key" ON "OrderAttribution"("orderId");

-- CreateIndex
CREATE INDEX "OrderAttribution_channel_idx" ON "OrderAttribution"("channel");

-- CreateIndex
CREATE INDEX "OrderAttribution_campaign_idx" ON "OrderAttribution"("campaign");

-- CreateIndex
CREATE INDEX "MarketingSpend_spendDate_idx" ON "MarketingSpend"("spendDate");

-- CreateIndex
CREATE INDEX "MarketingSpend_platform_idx" ON "MarketingSpend"("platform");

-- AddForeignKey
ALTER TABLE "OrderAttribution" ADD CONSTRAINT "OrderAttribution_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;



ALTER TABLE "OrderAttribution" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "OrderAttribution" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "OrderAttribution" FROM authenticated;
  END IF;
END $$;

ALTER TABLE "MarketingSpend" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "MarketingSpend" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "MarketingSpend" FROM authenticated;
  END IF;
END $$;
