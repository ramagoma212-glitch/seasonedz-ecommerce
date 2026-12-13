-- Milestone 206.7: internal product costs (additive only)

-- AlterTable
ALTER TABLE "ProductVariant" ADD COLUMN     "costPrice" DECIMAL(10,2);

-- AlterTable
ALTER TABLE "OrderItem" ADD COLUMN     "unitCostPrice" DECIMAL(10,2);
