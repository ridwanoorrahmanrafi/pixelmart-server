import { ObjectId } from "mongodb";
import { COLLECTIONS, getCollection } from "../../config/db.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import { AppError, escapeRegex, roundMoney } from "../../utils/response.js";
import { parseObjectId } from "../../utils/validate.js";

function serializeReview(doc) {
  return {
    id: String(doc._id),
    productId: doc.productId,
    productTitle: doc.productTitle || "Digital Product",
    productSlug: doc.productSlug || doc.productId,
    productThumbnail: doc.productThumbnail || "",
    buyerId: doc.buyerId,
    buyerName: doc.buyerName || "Verified Buyer",
    buyerImage: doc.buyerImage || "",
    sellerId: doc.sellerId || "",
    rating: Number(doc.rating) || 0,
    comment: doc.comment || "",
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

async function recalculateProductRating(productId) {
  const reviews = getCollection(COLLECTIONS.REVIEWS);
  const products = getCollection(COLLECTIONS.PRODUCTS);

  const [agg] = await reviews
    .aggregate([
      { $match: { productId: String(productId) } },
      {
        $group: {
          _id: null,
          avgRating: { $avg: "$rating" },
          count: { $sum: 1 },
        },
      },
    ])
    .toArray();

  if (ObjectId.isValid(String(productId))) {
    await products.updateOne(
      { _id: new ObjectId(String(productId)) },
      {
        $set: {
          ratingAvg: agg ? roundMoney(agg.avgRating) : 0,
          ratingCount: agg ? agg.count : 0,
        },
      }
    );
  }
}

export async function listFeaturedReviews(limit = 4) {
  const reviews = getCollection(COLLECTIONS.REVIEWS);
  const docs = await reviews
    .find({})
    .sort({ rating: -1, createdAt: -1 })
    .limit(Math.max(4, Math.min(limit, 8)))
    .toArray();
  return docs.map(serializeReview);
}

export async function listReviewsByProduct(productId) {
  const reviews = getCollection(COLLECTIONS.REVIEWS);
  const docs = await reviews
    .find({ productId: String(productId) })
    .sort({ createdAt: -1 })
    .toArray();
  return docs.map(serializeReview);
}

export async function listBuyerReviews(buyerId) {
  const reviews = getCollection(COLLECTIONS.REVIEWS);
  const docs = await reviews
    .find({ buyerId: String(buyerId) })
    .sort({ createdAt: -1 })
    .toArray();
  return docs.map(serializeReview);
}

export async function listBuyerReviewableProducts(buyerId) {
  const orders = getCollection(COLLECTIONS.ORDERS);
  const reviews = getCollection(COLLECTIONS.REVIEWS);

  const [purchased, existing] = await Promise.all([
    orders
      .aggregate([
        { $match: { buyerId: String(buyerId), paymentStatus: "paid" } },
        { $unwind: "$items" },
        {
          $group: {
            _id: "$items.productId",
            title: { $first: "$items.title" },
            thumbnailUrl: { $first: "$items.thumbnailUrl" },
            slug: { $first: "$items.slug" },
            purchasedAt: { $max: "$createdAt" },
          },
        },
      ])
      .toArray(),
    reviews.find({ buyerId: String(buyerId) }, { projection: { productId: 1 } }).toArray(),
  ]);

  const reviewedSet = new Set(existing.map((r) => String(r.productId)));
  return purchased
    .filter((p) => !reviewedSet.has(String(p._id)))
    .map((p) => ({
      productId: String(p._id),
      title: p.title,
      thumbnailUrl: p.thumbnailUrl,
      slug: p.slug || String(p._id),
      purchasedAt: p.purchasedAt,
    }));
}

export async function createBuyerReview(buyer, { productId, rating, comment }) {
  if (buyer.role !== "buyer") {
    throw new AppError("Only eligible Buyers can submit product reviews.", 403, "BUYER_ONLY");
  }

  const prodOid = parseObjectId(productId, "product ID");
  const product = await getCollection(COLLECTIONS.PRODUCTS).findOne({ _id: prodOid });
  if (!product) throw new AppError("Product not found.", 404, "PRODUCT_NOT_FOUND");

  // Sellers can never review their own products
  if (String(product.sellerId) === String(buyer.id)) {
    throw new AppError("You cannot review your own product.", 403, "SELF_REVIEW_FORBIDDEN");
  }

  // Must have a verified paid order containing this product
  const paidOrder = await getCollection(COLLECTIONS.ORDERS).findOne({
    buyerId: String(buyer.id),
    paymentStatus: "paid",
    "items.productId": String(product._id),
  });
  if (!paidOrder) {
    throw new AppError("Only verified purchasers of this product can leave a review.", 403, "PURCHASE_REQUIRED");
  }

  const numRating = Math.round(Number(rating));
  if (!Number.isFinite(numRating) || numRating < 1 || numRating > 5) {
    throw new AppError("Rating must be between 1 and 5 stars.", 400, "INVALID_RATING");
  }
  const cleanComment = String(comment || "").trim();
  if (cleanComment.length < 6 || cleanComment.length > 800) {
    throw new AppError("Review comment must be between 6 and 800 characters.", 400, "INVALID_COMMENT");
  }

  const reviews = getCollection(COLLECTIONS.REVIEWS);
  const existing = await reviews.findOne({
    productId: String(product._id),
    buyerId: String(buyer.id),
  });
  if (existing) {
    throw new AppError("You have already reviewed this product. You can edit your existing review.", 409, "DUPLICATE_REVIEW");
  }

  const now = new Date();
  const doc = {
    productId: String(product._id),
    productTitle: product.title,
    productSlug: product.slug,
    productThumbnail: product.thumbnailUrl,
    buyerId: String(buyer.id),
    buyerName: buyer.name,
    buyerImage: buyer.image || "",
    sellerId: String(product.sellerId),
    orderId: String(paidOrder._id),
    rating: numRating,
    comment: cleanComment,
    createdAt: now,
    updatedAt: now,
  };

  const res = await reviews.insertOne(doc);
  await recalculateProductRating(product._id);
  return serializeReview({ ...doc, _id: res.insertedId });
}

export async function updateBuyerReview(buyerId, reviewId, { rating, comment }) {
  const oid = parseObjectId(reviewId, "review ID");
  const reviews = getCollection(COLLECTIONS.REVIEWS);
  const existing = await reviews.findOne({ _id: oid });
  if (!existing) throw new AppError("Review not found.", 404, "REVIEW_NOT_FOUND");
  if (String(existing.buyerId) !== String(buyerId)) {
    throw new AppError("You can only edit your own reviews.", 403, "FORBIDDEN");
  }

  const update = { updatedAt: new Date() };
  if (rating !== undefined) {
    const numRating = Math.round(Number(rating));
    if (!Number.isFinite(numRating) || numRating < 1 || numRating > 5) {
      throw new AppError("Rating must be between 1 and 5 stars.", 400, "INVALID_RATING");
    }
    update.rating = numRating;
  }
  if (comment !== undefined) {
    const cleanComment = String(comment).trim();
    if (cleanComment.length < 6 || cleanComment.length > 800) {
      throw new AppError("Review comment must be between 6 and 800 characters.", 400, "INVALID_COMMENT");
    }
    update.comment = cleanComment;
  }

  const updated = await reviews.findOneAndUpdate(
    { _id: oid },
    { $set: update },
    { returnDocument: "after" }
  );
  await recalculateProductRating(existing.productId);
  return serializeReview(updated);
}

export async function deleteBuyerReview(buyerId, reviewId) {
  const oid = parseObjectId(reviewId, "review ID");
  const reviews = getCollection(COLLECTIONS.REVIEWS);
  const existing = await reviews.findOne({ _id: oid });
  if (!existing) throw new AppError("Review not found.", 404, "REVIEW_NOT_FOUND");
  if (String(existing.buyerId) !== String(buyerId)) {
    throw new AppError("You can only delete your own reviews.", 403, "FORBIDDEN");
  }

  await reviews.deleteOne({ _id: oid });
  await recalculateProductRating(existing.productId);
  return { deleted: true, id: String(oid) };
}

export async function listSellerReviews(sellerId, query) {
  const reviews = getCollection(COLLECTIONS.REVIEWS);
  const { page, limit, skip } = parsePagination(query, { defaultLimit: 12, maxLimit: 50 });

  const filter = { sellerId: String(sellerId) };
  if (query.productId && query.productId !== "all") {
    filter.productId = String(query.productId);
  }
  if (query.rating && Number(query.rating) >= 1 && Number(query.rating) <= 5) {
    filter.rating = Number(query.rating);
  }

  const [docs, total] = await Promise.all([
    reviews.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    reviews.countDocuments(filter),
  ]);

  return {
    items: docs.map(serializeReview),
    meta: buildPaginationMeta({ total, page, limit }),
  };
}

export async function listAdminReviews(query) {
  const reviews = getCollection(COLLECTIONS.REVIEWS);
  const { page, limit, skip } = parsePagination(query, { defaultLimit: 15, maxLimit: 50 });

  const filter = {};
  if (query.rating && Number(query.rating) >= 1 && Number(query.rating) <= 5) {
    filter.rating = Number(query.rating);
  }
  if (query.search) {
    const rx = new RegExp(escapeRegex(String(query.search).trim()), "i");
    filter.$or = [{ productTitle: rx }, { buyerName: rx }, { comment: rx }];
  }

  const [docs, total] = await Promise.all([
    reviews.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    reviews.countDocuments(filter),
  ]);

  return {
    items: docs.map(serializeReview),
    meta: buildPaginationMeta({ total, page, limit }),
  };
}

export async function removeAdminReview(reviewId, moderationReason) {
  const cleanReason = String(moderationReason || "").trim();
  if (cleanReason.length < 5) {
    throw new AppError("A clear moderation reason (minimum 5 characters) is required.", 400, "MODERATION_REASON_REQUIRED");
  }

  const oid = parseObjectId(reviewId, "review ID");
  const reviews = getCollection(COLLECTIONS.REVIEWS);
  const existing = await reviews.findOne({ _id: oid });
  if (!existing) throw new AppError("Review not found.", 404, "REVIEW_NOT_FOUND");

  await reviews.deleteOne({ _id: oid });
  await recalculateProductRating(existing.productId);
  console.log(`[Moderation] Review ${reviewId} removed. Reason: ${cleanReason}`);

  return { deleted: true, id: String(oid), moderationReason: cleanReason };
}
