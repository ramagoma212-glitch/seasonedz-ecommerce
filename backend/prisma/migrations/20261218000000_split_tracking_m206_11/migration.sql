-- Milestone 206.11: per-shipment and per-parcel tracking for orders that
-- ship as several courier shipments or parcels (additive only, all nullable).

-- AlterTable
ALTER TABLE "CourierShipmentPart" ADD COLUMN     "deliveredAt" TIMESTAMP(3),
ADD COLUMN     "deliveredParcelReferences" JSONB,
ADD COLUMN     "lastCourierStatus" TEXT,
ADD COLUMN     "lastCourierStatusAt" TIMESTAMP(3),
ADD COLUMN     "trackingStage" TEXT;

-- AlterTable
ALTER TABLE "Shipping" ADD COLUMN     "courierParcelsDelivered" JSONB;
