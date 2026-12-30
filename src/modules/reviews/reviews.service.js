import { ObjectId } from "mongodb";
import { COLLECTIONS, getCollection } from "../../config/db.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import { AppError, escapeRegex, roundMoney } from "../../utils/response.js";
import { parseObjectId } from "../../utils/validate.js";

async function recalculateProductRating(productIdStr) {
  const [agg] = await getCollection(COLLECTIONS.REVIEWS)
    .aggregate([
      { $match: { productId: String(productIdStr) } },
      { $group: { _id: null, avg: { $avg: "$rating" }, count: { $sum: 1 } } },
    ])
    .toArray();
  const ratingAvg = agg ? roundMoney(agg.avg) : 0;
  const ratingCount = agg ? agg.count : 0;
  if (ObjectId.isValid(productIdStr)) {
    await getCollection(COLLECTIONS.PRODUCTS).updateOne(
      { _id: new ObjectId(productIdStr) },
      { $set: { ratingAvg, ratingCount } }
    );
  }
}

export async function listFeaturedReviews(limit = 6) {
  const docs = await getCollection(COLLECTIONS.REVIEWS)
    .find({})
    .sort({ rating: -1, createdAt: -1 })
    .limit(Math.min(limit, 12))
    .toArray();
  return docs.map((r) => ({
    id: String(r._id),
    productId: r.productId,
    productTitle: r.productTitle,
    productSlug: r.productSlug,
    productThumbnail: r.productThumbnail || "",
    buyerName: r.buyerName,
    buyerImage: r.buyerImage || "",
    rating: r.rating,
    comment: r.comment,
    createdAt: r.createdAt,
  }));
}

export async function listProductReviews(productId) {
  const oid = parseObjectId(productId, "product ID");
  const docs = await getCollection(COLLECTIONS.REVIEWS)
    .find({ productId: String(oid) })
    .sort({ createdAt: -1 })
    .toArray();
  return docs.map((r) => ({
    id: String(r._id),
    productId: r.productId,
    buyerId: r.buyerId,
    buyerName: r.buyerName,
    buyerImage: r.buyerImage || "",
    rating: r.rating,
    comment: r.comment,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }));
}

export async function listBuyerReviews(buyerId) {
  const docs = await getCollection(COLLECTIONS.REVIEWS)
    .find({ buyerId: String(buyerId) })
    .sort({ createdAt: -1 })
    .toArray();
  return docs.map((r) => ({
    id: String(r._id),
    productId: r.productId,
    productTitle: r.productTitle,
    productSlug: r.productSlug,
    productThumbnail: r.productThumbnail || "",
    rating: r.rating,
    comment: r.comment,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }));
}

export async function listSellerReviews(sellerId, query) {
  const filter = { sellerId: String(sellerId) };
  if (query.productId && ObjectId.isValid(String(query.productId))) filter.productId = String(query.productId);
  if (query.rating && Number(query.rating) >= 1 && Number(query.rating) <= 5) filter.rating = Number(query.rating);

  const docs = await getCollection(COLLECTIONS.REVIEWS).find(filter).sort({ createdAt: -1 }).toArray();
  return docs.map((r) => ({
    id: String(r._id),
    productId: r.productId,
    productTitle: r.productTitle,
    productSlug: r.productSlug,
    buyerName: r.buyerName,
    buyerImage: r.buyerImage || "",
    rating: r.rating,
    comment: r.comment,
    createdAt: r.createdAt,
  }));
}

export async function createReview(buyer, payload) {
  const prodOid = parseObjectId(payload.productId, "product ID");
  const rating = Math.floor(Number(payload.rating));
  const comment = String(payload.comment || "").trim();

  if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
    throw new AppError("Rating must be between 1 and 5 stars.", 400, "INVALID_RATING");
  }
  if (comment.length < 5 || comment.length > 800) {
    throw new AppError("Review comment must be between 5 and 800 characters.", 400, "INVALID_COMMENT");
  }

  const product = await getCollection(COLLECTIONS.PRODUCTS).findOne({ _id: prodOid });
  if (!product) throw new AppError("Product not found.", 404, "PRODUCT_NOT_FOUND");
  if (String(product.sellerId) === String(buyer.id)) {
    throw new AppError("Sellers cannot review their own products.", 403, "SELF_REVIEW_FORBIDDEN");
  }

  const paidOrder = await getCollection(COLLECTIONS.ORDERS).findOne({
    buyerId: String(buyer.id),
    paymentStatus: "paid",
    "items.productId": String(prodOid),
  });
  if (!paidOrder) {
    throw new AppError("Only verified buyers who purchased this product can submit a review.", 403, "VERIFIED_PURCHASE_REQUIRED");
  }

  const now = new Date();
  const doc = {
    productId: String(prodOid),
    productTitle: product.title,
    productSlug: product.slug,
    productThumbnail: product.thumbnailUrl || "",
    buyerId: String(buyer.id),
    buyerName: buyer.name,
    buyerImage: buyer.image || "",
    sellerId: String(product.sellerId),
    orderId: String(paidOrder._id),
    rating,
    comment,
    createdAt: now,
    updatedAt: now,
  };
  const res = await getCollection(COLLECTIONS.REVIEWS).insertOne(doc);
  await recalculateProductRating(String(prodOid));
  return { id: String(res.insertedId), ...doc };
}

export async function updateReview(buyer, reviewId, payload) {
  const oid = parseObjectId(reviewId, "review ID");
  const reviews = getCollection(COLLECTIONS.REVIEWS);
  const existing = await reviews.findOne({ _id: oid });
  if (!existing) throw new AppError("Review not found.", 404, "REVIEW_NOT_FOUND");
  if (String(existing.buyerId) !== String(buyer.id)) {
    throw new AppError("You can only edit your own reviews.", 403, "FORBIDDEN");
  }

  const update = { updatedAt: new Date() };
  if (payload.rating !== undefined) {
    const rating = Math.floor(Number(payload.rating));
    if (!Number.isFinite(rating) || rating < 1 || rating > 5) throw new AppError("Invalid rating.", 400, "INVALID_RATING");
    update.rating = rating;
  }
  if (payload.comment !== undefined) {
    const comment = String(payload.comment).trim();
    if (comment.length < 5 || comment.length > 800) {
      throw new AppError("Comment must be 5–800 characters.", 400, "INVALID_COMMENT");
    }
    update.comment = comment;
  }

  const updated = await reviews.findOneAndUpdate({ _id: oid }, { $set: update }, { returnDocument: "after" });
  await recalculateProductRating(existing.productId);
  return { id: String(updated._id), ...updated };
}

export async function deleteReviewByOwner(buyer, reviewId) {
  const oid = parseObjectId(reviewId, "review ID");
  const reviews = getCollection(COLLECTIONS.REVIEWS);
  const existing = await reviews.findOne({ _id: oid });
  if (!existing) throw new AppError("Review not found.", 404, "REVIEW_NOT_FOUND");
  if (String(existing.buyerId) !== String(buyer.id)) {
    throw new AppError("You can only delete your own reviews.", 403, "FORBIDDEN");
  }
  await reviews.deleteOne({ _id: oid });
  await recalculateProductRating(existing.productId);
  return { id: String(oid), deleted: true };
}

export async function listAdminReviews(query) {
  const reviews = getCollection(COLLECTIONS.REVIEWS);
  const { page, limit, skip } = parsePagination(query, { defaultLimit: 12, maxLimit: 50 });

  const filter = {};
  if (query.rating && Number(query.rating) >= 1 && Number(query.rating) <= 5) filter.rating = Number(query.rating);
  if (query.search) {
    const rx = new RegExp(escapeRegex(String(query.search).trim()), "i");
    filter.$or = [{ productTitle: rx }, { buyerName: rx }, { comment: rx }];
  }

  const [docs, total] = await Promise.all([
    reviews.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    reviews.countDocuments(filter),
  ]);

  return {
    items: docs.map((r) => ({
      id: String(r._id),
      productId: r.productId,
      productTitle: r.productTitle,
      productSlug: r.productSlug,
      buyerName: r.buyerName,
      buyerImage: r.buyerImage || "",
      rating: r.rating,
      comment: r.comment,
      createdAt: r.createdAt,
    })),
    meta: buildPaginationMeta({ total, page, limit }),
  };
}

export async function deleteReviewByAdmin(reviewId, reason) {
  const cleanReason = String(reason || "").trim();
  if (cleanReason.length < 5) {
    throw new AppError("A moderation reason (minimum 5 characters) is required.", 400, "MODERATION_REASON_REQUIRED");
  }
  const oid = parseObjectId(reviewId, "review ID");
  const reviews = getCollection(COLLECTIONS.REVIEWS);
  const existing = await reviews.findOne({ _id: oid });
  if (!existing) throw new AppError("Review not found.", 404, "REVIEW_NOT_FOUND");
  await reviews.deleteOne({ _id: oid });
  await recalculateProductRating(existing.productId);
  console.log(`[Admin Moderation] Deleted review ${reviewId}. Reason: ${cleanReason}`);
  return { id: String(oid), deleted: true, reason: cleanReason };
}
