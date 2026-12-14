-- Milestone 207: provisional checkout, payment attempts, checkout audit,
-- payment exceptions and checkout settings. Additive only.

-- CreateEnum
CREATE TYPE "CheckoutState" AS ENUM ('AWAITING_PAYMENT', 'CONFIRMED', 'EXPIRED', 'PAYMENT_EXCEPTION');

-- CreateEnum
CREATE TYPE "PaymentAttemptStatus" AS ENUM ('INITIATED', 'COMPLETE', 'FAILED', 'CANCELLED', 'NOT_PAID_CONFIRMED');

-- CreateEnum
CREATE TYPE "PaymentExceptionType" AS ENUM ('PAID_AFTER_EXPIRY', 'PAID_AFTER_CANCELLATION', 'SEPARATE_DUPLICATE_PAYMENT', 'STOCK_UNAVAILABLE_AFTER_PAYMENT', 'COUPON_UNAVAILABLE_AFTER_PAYMENT', 'PAYMENT_FOUND_WITHOUT_NOTIFICATION');

-- CreateEnum
CREATE TYPE "PaymentExceptionStatus" AS ENUM ('OPEN', 'RESOLVED');

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "bankTransferReminderSentAt" TIMESTAMP(3),
ADD COLUMN     "checkoutState" "CheckoutState",
ADD COLUMN     "checkoutTokenHash" TEXT,
ADD COLUMN     "isTestOrder" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "reservationExpiresAt" TIMESTAMP(3),
ADD COLUMN     "releasedCouponSnapshot" JSONB,
ADD COLUMN     "reservationReleasedAt" TIMESTAMP(3),
ADD COLUMN     "testMarkedAt" TIMESTAMP(3),
ADD COLUMN     "testMarkedByAdminEmail" TEXT,
ADD COLUMN     "testNote" TEXT;

-- CreateTable
CREATE TABLE "PaymentAttempt" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "status" "PaymentAttemptStatus" NOT NULL DEFAULT 'INITIATED',
    "amount" DECIMAL(10,2) NOT NULL,
    "pfPaymentId" TEXT,
    "initiatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "returnedAt" TIMESTAMP(3),
    "cancelReturnedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CheckoutEvent" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "attemptReference" TEXT,
    "type" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CheckoutEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentException" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "type" "PaymentExceptionType" NOT NULL,
    "status" "PaymentExceptionStatus" NOT NULL DEFAULT 'OPEN',
    "dedupeKey" TEXT NOT NULL,
    "attemptReference" TEXT,
    "pfPaymentId" TEXT,
    "amount" DECIMAL(10,2),
    "detail" TEXT NOT NULL,
    "resolutionNote" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolvedByAdminEmail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentException_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CheckoutSettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "provisionalCheckoutEnabled" BOOLEAN NOT NULL DEFAULT false,
    "provisionalCheckoutActivatedAt" TIMESTAMP(3),
    "reservationMinutes" INTEGER NOT NULL DEFAULT 60,
    "bankTransferReminderDays" INTEGER NOT NULL DEFAULT 3,
    "bankTransferRemindersEnabled" BOOLEAN NOT NULL DEFAULT false,
    "bankTransferRemindersEnabledAt" TIMESTAMP(3),
    "payfastLookupVerifiedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedByAdminEmail" TEXT,

    CONSTRAINT "CheckoutSettings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PaymentAttempt_reference_key" ON "PaymentAttempt"("reference");

-- CreateIndex
CREATE INDEX "PaymentAttempt_status_initiatedAt_idx" ON "PaymentAttempt"("status", "initiatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentAttempt_orderId_sequence_key" ON "PaymentAttempt"("orderId", "sequence");

-- CreateIndex
CREATE INDEX "CheckoutEvent_orderId_createdAt_idx" ON "CheckoutEvent"("orderId", "createdAt");

-- CreateIndex
CREATE INDEX "CheckoutEvent_type_createdAt_idx" ON "CheckoutEvent"("type", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentException_dedupeKey_key" ON "PaymentException"("dedupeKey");

-- CreateIndex
CREATE INDEX "PaymentException_status_createdAt_idx" ON "PaymentException"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Order_checkoutState_reservationExpiresAt_idx" ON "Order"("checkoutState", "reservationExpiresAt");

-- CreateIndex
CREATE INDEX "Order_isTestOrder_idx" ON "Order"("isTestOrder");

-- AddForeignKey
ALTER TABLE "PaymentAttempt" ADD CONSTRAINT "PaymentAttempt_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CheckoutEvent" ADD CONSTRAINT "CheckoutEvent_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentException" ADD CONSTRAINT "PaymentException_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;


ALTER TABLE "PaymentAttempt" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "PaymentAttempt" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "PaymentAttempt" FROM authenticated;
  END IF;
END $$;

ALTER TABLE "CheckoutEvent" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "CheckoutEvent" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "CheckoutEvent" FROM authenticated;
  END IF;
END $$;

ALTER TABLE "PaymentException" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "PaymentException" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "PaymentException" FROM authenticated;
  END IF;
END $$;

ALTER TABLE "CheckoutSettings" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "CheckoutSettings" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "CheckoutSettings" FROM authenticated;
  END IF;
END $$;
