-- Milestone 206.15: automatic production pilot, pause and tracking release (additive only).
ALTER TABLE "CourierSettings" ADD COLUMN "autoPilotAuthorisedAt" TIMESTAMP(3);
ALTER TABLE "CourierSettings" ADD COLUMN "autoPilotOrderId" TEXT;
ALTER TABLE "CourierSettings" ADD COLUMN "autoBookingPausedAt" TIMESTAMP(3);
ALTER TABLE "CourierSettings" ADD COLUMN "autoBookingPausedReason" TEXT;
ALTER TABLE "CourierSettings" ADD COLUMN "trackingReleasedAt" TIMESTAMP(3);
