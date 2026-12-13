-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "shippingWeightBelowScaleResolution" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "ProductVariant" ADD COLUMN     "shippingWeightBelowScaleResolution" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Shipping" ADD COLUMN     "courierParcelReferences" JSONB,
ADD COLUMN     "parcelPlan" JSONB;

-- AlterTable
ALTER TABLE "PackagingProfile" ADD COLUMN     "maxPackedWeightKg" DECIMAL(10,3);

-- AlterTable
ALTER TABLE "CourierSettings" ADD COLUMN     "lockerParcelsPerShipment" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "serviceParcelLimits" JSONB;

-- CreateTable
CREATE TABLE "CourierShipmentPart" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "partIndex" INTEGER NOT NULL,
    "parcelIndexes" INTEGER[],
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "serviceLevelCode" TEXT,
    "serviceName" TEXT,
    "quotedCost" DECIMAL(10,2),
    "courierCost" DECIMAL(10,2),
    "courierShipmentId" TEXT,
    "trackingNumber" TEXT,
    "trackingUrl" TEXT,
    "parcelReferences" JSONB,
    "attemptedAt" TIMESTAMP(3),
    "bookedAt" TIMESTAMP(3),
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourierShipmentPart_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CourierShipmentPart_courierShipmentId_idx" ON "CourierShipmentPart"("courierShipmentId");

-- CreateIndex
CREATE INDEX "CourierShipmentPart_trackingNumber_idx" ON "CourierShipmentPart"("trackingNumber");

-- CreateIndex
CREATE UNIQUE INDEX "CourierShipmentPart_orderId_partIndex_key" ON "CourierShipmentPart"("orderId", "partIndex");

-- AddForeignKey
ALTER TABLE "CourierShipmentPart" ADD CONSTRAINT "CourierShipmentPart_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Same lockdown as the other courier tables: only the backend's own
-- connection reads and writes shipment parts.
ALTER TABLE "CourierShipmentPart" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "CourierShipmentPart" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "CourierShipmentPart" FROM authenticated;
  END IF;
END $$;

-- Owner-confirmed (Milestone 206.3): a Courier Guy A4 flyer carries at
-- most 2 kg packed, as a starting limit the owner can change. Only set
-- if nobody has chosen a limit yet.
UPDATE "PackagingProfile" SET "maxPackedWeightKg" = 2.000
  WHERE "id" = 'courier-guy-a4-flyer' AND "maxPackedWeightKg" IS NULL;

-- Owner-confirmed: the 12 rotating crayons read 0.00 on the scale. That
-- is below the scale's reliable range, not a zero weight, so the weight
-- stays unknown and unverified.
UPDATE "Product" SET "shippingWeightBelowScaleResolution" = true
  WHERE "slug" = 'rotating-wax-crayons-12-colours' AND "shippingWeightGrams" IS NULL;
