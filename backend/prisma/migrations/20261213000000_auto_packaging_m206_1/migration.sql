-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "defaultPackagingProfileId" TEXT;

-- AlterTable
ALTER TABLE "ProductVariant" ADD COLUMN     "defaultPackagingProfileId" TEXT;

-- AlterTable
ALTER TABLE "Shipping" ADD COLUMN     "autoPackagingNote" TEXT,
ADD COLUMN     "contentsWeightGrams" INTEGER,
ADD COLUMN     "courierQuoteOptions" JSONB,
ADD COLUMN     "courierQuotedAt" TIMESTAMP(3),
ADD COLUMN     "packagingProfileName" TEXT,
ADD COLUMN     "packagingWeightKgSnapshot" DECIMAL(10,3),
ADD COLUMN     "parcelMeasurementsVerified" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "parcelSource" TEXT;

-- AlterTable
ALTER TABLE "PackagingProfile" ADD COLUMN     "innerHeightCm" DECIMAL(10,1),
ADD COLUMN     "innerLengthCm" DECIMAL(10,1),
ADD COLUMN     "innerWidthCm" DECIMAL(10,1),
ADD COLUMN     "isVerified" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "maxContentsWeightKg" DECIMAL(10,3);

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_defaultPackagingProfileId_fkey" FOREIGN KEY ("defaultPackagingProfileId") REFERENCES "PackagingProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductVariant" ADD CONSTRAINT "ProductVariant_defaultPackagingProfileId_fkey" FOREIGN KEY ("defaultPackagingProfileId") REFERENCES "PackagingProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

