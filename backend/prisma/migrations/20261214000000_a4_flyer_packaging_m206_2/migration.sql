-- AlterTable
ALTER TABLE "PackagingProfile" ADD COLUMN     "heightAllowanceCm" DECIMAL(10,1),
ADD COLUMN     "packagingType" TEXT NOT NULL DEFAULT 'RIGID',
ALTER COLUMN "packagingWeightKg" DROP NOT NULL,
ALTER COLUMN "heightCm" DROP NOT NULL,
ALTER COLUMN "packagingCost" DROP NOT NULL;

-- AlterTable
ALTER TABLE "CourierSettings" ADD COLUMN     "defaultPackagingProfileId" TEXT;

-- AddForeignKey
ALTER TABLE "CourierSettings" ADD CONSTRAINT "CourierSettings_defaultPackagingProfileId_fkey" FOREIGN KEY ("defaultPackagingProfileId") REFERENCES "PackagingProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Owner-confirmed packaging (Milestone 206.2): every product and bundle
-- ships in a Courier Guy A4 plastic flyer bag. Nominal 35 x 25 cm, not yet
-- physically verified; empty weight, cost and height allowance unknown, so
-- they stay empty. Unverified: estimates only, never bookable.
INSERT INTO "PackagingProfile" ("id", "name", "packagingType", "packagingWeightKg", "lengthCm", "widthCm", "heightCm", "heightAllowanceCm", "packagingCost", "isActive", "isVerified", "updatedAt")
VALUES ('courier-guy-a4-flyer', 'Courier Guy A4 Flyer', 'FLEXIBLE', NULL, 35.0, 25.0, NULL, NULL, NULL, true, false, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;

-- Store-wide default, so new products get it automatically.
INSERT INTO "CourierSettings" ("id", "defaultPackagingProfileId", "updatedAt")
VALUES ('default', 'courier-guy-a4-flyer', CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO UPDATE SET "defaultPackagingProfileId" = EXCLUDED."defaultPackagingProfileId";

-- Explicit default on every physical product (bundles included). Variants
-- are left empty on purpose: an empty variant uses its product's default,
-- so changing a product's packaging later also changes its variants.
UPDATE "Product" SET "defaultPackagingProfileId" = 'courier-guy-a4-flyer' WHERE "productType" = 'PHYSICAL' AND "defaultPackagingProfileId" IS NULL;
