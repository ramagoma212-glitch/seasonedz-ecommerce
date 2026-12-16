// Milestone 213: a product's public rating must always rest on genuine,
// approved reviews, whatever Product.ratingAverage/reviewCount hold. Pure
// mapping test, no database access.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import { toProductOutput, type ProductWithRelations } from "./product.service.js";

function product(approvedReviews: number): ProductWithRelations {
  return {
    id: "p1", name: "Crayons", slug: "crayons", sku: "SG-1", description: "", shortDescription: "", status: "ACTIVE", productType: "PHYSICAL",
    price: new Prisma.Decimal(80), oldPrice: null, stockQuantity: 5, lowStockThreshold: 1, hasVariants: false, variants: [], variantOptions: [],
    images: [], features: [], tags: [], category: { id: "c1", name: "Crayons", slug: "crayons" }, ageRange: "3+ years",
    ratingAverage: new Prisma.Decimal(4.5), reviewCount: 22, createdAt: new Date(), updatedAt: new Date(),
    _count: { reviews: approvedReviews },
  } as unknown as ProductWithRelations;
}

test("a stored rating with no approved reviews behind it is never published", () => {
  const output = toProductOutput(product(0));
  assert.equal(output.ratingAverage, 0);
  assert.equal(output.reviewCount, 0);
});

test("a genuine rating is published with the real number of approved reviews", () => {
  const output = toProductOutput(product(3));
  assert.equal(output.ratingAverage, 4.5);
  assert.equal(output.reviewCount, 3);
});
