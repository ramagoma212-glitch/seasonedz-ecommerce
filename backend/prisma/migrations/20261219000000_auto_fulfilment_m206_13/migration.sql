-- Milestone 206.13: automatic fulfilment controls. Additive, nullable only.
ALTER TABLE "CourierSettings" ADD COLUMN "dailyCourierSpendLimit" DECIMAL(10,2);
ALTER TABLE "CourierSettings" ADD COLUMN "autoBookingReleasedAt" TIMESTAMP(3);
ALTER TABLE "CourierSettings" ADD COLUMN "autoBookingReleasedByAdminUserId" TEXT;
ALTER TABLE "Shipping" ADD COLUMN "autoBookingHeldReason" TEXT;
ALTER TABLE "Shipping" ADD COLUMN "autoBookingHeldAt" TIMESTAMP(3);
