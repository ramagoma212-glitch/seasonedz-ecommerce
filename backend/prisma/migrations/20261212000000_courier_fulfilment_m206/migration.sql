-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "shippingDimensionsVerified" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "shippingHeightCm" DECIMAL(10,1),
ADD COLUMN     "shippingLengthCm" DECIMAL(10,1),
ADD COLUMN     "shippingWeightGrams" INTEGER,
ADD COLUMN     "shippingWeightVerified" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "shippingWidthCm" DECIMAL(10,1);

-- AlterTable
ALTER TABLE "ProductVariant" ADD COLUMN     "shippingDimensionsVerified" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "shippingHeightCm" DECIMAL(10,1),
ADD COLUMN     "shippingLengthCm" DECIMAL(10,1),
ADD COLUMN     "shippingWeightGrams" INTEGER,
ADD COLUMN     "shippingWeightVerified" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "shippingWidthCm" DECIMAL(10,1);

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "lockerPickupPointAddress" TEXT,
ADD COLUMN     "lockerPickupPointId" TEXT,
ADD COLUMN     "lockerPickupPointName" TEXT,
ADD COLUMN     "lockerPickupPointProvider" TEXT;

-- AlterTable
ALTER TABLE "Shipping" ADD COLUMN     "bookingInFlightAt" TIMESTAMP(3),
ADD COLUMN     "bookingOutcomeUncertain" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "courierEstimatedCost" DECIMAL(10,2),
ADD COLUMN     "dispatchApprovedAt" TIMESTAMP(3),
ADD COLUMN     "dispatchApprovedByAdminUserId" TEXT,
ADD COLUMN     "packagingCost" DECIMAL(10,2),
ADD COLUMN     "packagingProfileId" TEXT,
ADD COLUMN     "packedAt" TIMESTAMP(3),
ADD COLUMN     "packedByAdminUserId" TEXT,
ADD COLUMN     "parcelHeightCm" DECIMAL(10,1),
ADD COLUMN     "parcelLengthCm" DECIMAL(10,1),
ADD COLUMN     "parcelWeightKg" DECIMAL(10,3),
ADD COLUMN     "parcelWidthCm" DECIMAL(10,1),
ADD COLUMN     "readyForCollectionAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ProductBundleComponent" (
    "id" TEXT NOT NULL,
    "bundleProductId" TEXT NOT NULL,
    "componentProductId" TEXT NOT NULL,
    "componentVariantId" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductBundleComponent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PackagingProfile" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "packagingWeightKg" DECIMAL(10,3) NOT NULL,
    "lengthCm" DECIMAL(10,1) NOT NULL,
    "widthCm" DECIMAL(10,1) NOT NULL,
    "heightCm" DECIMAL(10,1) NOT NULL,
    "packagingCost" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PackagingProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourierSettings" (
    "id" TEXT NOT NULL,
    "bookingCostLimit" DECIMAL(10,2),
    "trackingEmailsEnabled" BOOLEAN NOT NULL DEFAULT true,
    "staffMayApproveDispatch" BOOLEAN NOT NULL DEFAULT false,
    "updatedByAdminUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourierSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourierEvent" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "actorAdminUserId" TEXT,
    "actorEmail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CourierEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProductBundleComponent_bundleProductId_idx" ON "ProductBundleComponent"("bundleProductId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductBundleComponent_bundleProductId_componentProductId_c_key" ON "ProductBundleComponent"("bundleProductId", "componentProductId", "componentVariantId");

-- CreateIndex
CREATE UNIQUE INDEX "PackagingProfile_name_key" ON "PackagingProfile"("name");

-- CreateIndex
CREATE INDEX "CourierEvent_orderId_createdAt_idx" ON "CourierEvent"("orderId", "createdAt");

-- CreateIndex
CREATE INDEX "CourierEvent_type_createdAt_idx" ON "CourierEvent"("type", "createdAt");

-- AddForeignKey
ALTER TABLE "ProductBundleComponent" ADD CONSTRAINT "ProductBundleComponent_bundleProductId_fkey" FOREIGN KEY ("bundleProductId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductBundleComponent" ADD CONSTRAINT "ProductBundleComponent_componentProductId_fkey" FOREIGN KEY ("componentProductId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductBundleComponent" ADD CONSTRAINT "ProductBundleComponent_componentVariantId_fkey" FOREIGN KEY ("componentVariantId") REFERENCES "ProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Shipping" ADD CONSTRAINT "Shipping_packagingProfileId_fkey" FOREIGN KEY ("packagingProfileId") REFERENCES "PackagingProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierEvent" ADD CONSTRAINT "CourierEvent_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Milestone 154 hardening, applied to the new tables: the backend's own
-- connection owns these tables and is unaffected; Supabase's public
-- anon/authenticated roles get no access.
ALTER TABLE "PackagingProfile" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CourierSettings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CourierEvent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ProductBundleComponent" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "PackagingProfile", "CourierSettings", "CourierEvent", "ProductBundleComponent" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "PackagingProfile", "CourierSettings", "CourierEvent", "ProductBundleComponent" FROM authenticated;
  END IF;
END $$;

-- Owner-confirmed measurements (Milestone 206, from historical business
-- records). Only the new columns are written. Book thickness is not
-- known, so book dimensions stay unverified. The 60-colour marker set
-- and the 12 rotating crayons have no confirmed measurements yet.
UPDATE "Product" SET "shippingWeightGrams" = 108, "shippingWeightVerified" = true,
  "shippingLengthCm" = 29.7, "shippingWidthCm" = 21.0, "shippingDimensionsVerified" = false
  WHERE "slug" = 'abc-colouring-book-for-kids-with-fun-facts';
UPDATE "Product" SET "shippingWeightGrams" = 187, "shippingWeightVerified" = true,
  "shippingLengthCm" = 29.7, "shippingWidthCm" = 21.0, "shippingDimensionsVerified" = false
  WHERE "slug" IN ('little-hands-big-faith-old-testament-bible-colouring-book', 'little-hands-big-faith-new-testament-bible-colouring-book');
UPDATE "Product" SET "shippingWeightGrams" = 260, "shippingWeightVerified" = true,
  "shippingLengthCm" = 29.7, "shippingWidthCm" = 21.0, "shippingDimensionsVerified" = false
  WHERE "slug" = 'mindfulness-colouring-book-for-adults';
UPDATE "ProductVariant" SET "shippingWeightGrams" = 250, "shippingWeightVerified" = true,
  "shippingLengthCm" = 20.0, "shippingWidthCm" = 18.0, "shippingHeightCm" = 3.0, "shippingDimensionsVerified" = false
  WHERE "sku" = 'SG-0011' AND "productId" = (SELECT "id" FROM "Product" WHERE "slug" = 'acrylic-marker-set-24-colours');

-- Bundle contents, so bundle weights come from their parts.
INSERT INTO "ProductBundleComponent" ("id", "bundleProductId", "componentProductId", "componentVariantId", "quantity")
SELECT gen_random_uuid()::text, b."id", c."id", v."id", 1
FROM (VALUES
  ('abc-book-and-markers-bundle', 'abc-colouring-book-for-kids-with-fun-facts', NULL),
  ('abc-book-and-markers-bundle', 'rotating-wax-crayons-12-colours', NULL),
  ('bible-colouring-book-bundle', 'little-hands-big-faith-old-testament-bible-colouring-book', NULL),
  ('bible-colouring-book-bundle', 'little-hands-big-faith-new-testament-bible-colouring-book', NULL),
  ('mindfulness-book-and-markers-bundle', 'mindfulness-colouring-book-for-adults', NULL),
  ('mindfulness-book-and-markers-bundle', 'acrylic-marker-set-24-colours', 'SG-0011'),
  ('new-testament-bible-colouring-book-and-24-acrylic-markers-bundle-for-kids-ages-6-to-10', 'little-hands-big-faith-new-testament-bible-colouring-book', NULL),
  ('new-testament-bible-colouring-book-and-24-acrylic-markers-bundle-for-kids-ages-6-to-10', 'acrylic-marker-set-24-colours', 'SG-0011'),
  ('school-starter-colouring-pack', 'little-hands-big-faith-old-testament-bible-colouring-book', NULL),
  ('school-starter-colouring-pack', 'acrylic-marker-set-24-colours', 'SG-0011')
) AS m("bundleSlug", "componentSlug", "variantSku")
JOIN "Product" b ON b."slug" = m."bundleSlug"
JOIN "Product" c ON c."slug" = m."componentSlug"
LEFT JOIN "ProductVariant" v ON v."productId" = c."id" AND v."sku" = m."variantSku"
ON CONFLICT DO NOTHING;
