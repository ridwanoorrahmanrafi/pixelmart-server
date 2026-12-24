import { COLLECTIONS, getCollection } from "../../config/db.js";
import { AppError, roundMoney } from "../../utils/response.js";
import { parseObjectId } from "../../utils/validate.js";

/**
 * Optional 3: Coupon & Discount System
 * To strictly preserve the six-collection MongoDB schema (`users`, `categories`,
 * `products`, `orders`, `payments`, `reviews`), coupons are embedded inside the
 * creating Admin's `users.coupons[]` array rather than adding a 7th collection.
 */
function normalizeCode(code) {
  return String(code || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
}

function serializeCoupon(coupon, ownerId) {
  return {
    code: coupon.code,
    description: coupon.description || "",
    discountType: coupon.discountType,
    discountValue: coupon.discountValue,
    minOrderAmount: coupon.minOrderAmount || 0,
    maxDiscountAmount: coupon.maxDiscountAmount || null,
    expiresAt: coupon.expiresAt || null,
    usageLimit: coupon.usageLimit ?? null,
    usedCount: coupon.usedCount || 0,
    isActive: Boolean(coupon.isActive),
    ownerId: String(ownerId),
    createdAt: coupon.createdAt || null,
  };
}

export async function listCoupons() {
  const users = getCollection(COLLECTIONS.USERS);
  const admins = await users
    .find({ role: "admin", "coupons.0": { $exists: true } }, { projection: { coupons: 1 } })
    .toArray();

  const items = [];
  for (const admin of admins) {
    for (const coupon of admin.coupons || []) {
      items.push(serializeCoupon(coupon, admin._id));
    }
  }
  return items.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
}

export async function createCoupon(adminUserId, payload) {
  const users = getCollection(COLLECTIONS.USERS);
  const code = normalizeCode(payload.code);
  if (!code || code.length < 3 || code.length > 24) {
    throw new AppError("Coupon code must be 3–24 alphanumeric characters.", 400, "INVALID_COUPON_CODE");
  }

  const existing = await users.findOne({ "coupons.code": code });
  if (existing) {
    throw new AppError(`Coupon "${code}" already exists.`, 409, "DUPLICATE_COUPON");
  }

  const discountType = payload.discountType === "fixed" ? "fixed" : "percent";
  const discountValue = Number(payload.discountValue);
  if (!Number.isFinite(discountValue) || discountValue <= 0) {
    throw new AppError("Discount value must be greater than 0.", 400, "INVALID_DISCOUNT_VALUE");
  }
  if (discountType === "percent" && discountValue > 90) {
    throw new AppError("Percentage discount cannot exceed 90%.", 400, "INVALID_DISCOUNT_VALUE");
  }

  const expiresAt = payload.expiresAt ? new Date(payload.expiresAt) : null;
  if (expiresAt && Number.isNaN(expiresAt.getTime())) {
    throw new AppError("Invalid coupon expiration date.", 400, "INVALID_EXPIRY");
  }

  const coupon = {
    code,
    description: String(payload.description || "").trim().slice(0, 140),
    discountType,
    discountValue: roundMoney(discountValue),
    minOrderAmount: roundMoney(Math.max(0, Number(payload.minOrderAmount) || 0)),
    maxDiscountAmount: payload.maxDiscountAmount ? roundMoney(Math.max(0, Number(payload.maxDiscountAmount))) : null,
    expiresAt,
    usageLimit: payload.usageLimit ? Math.max(1, Number.parseInt(payload.usageLimit, 10)) : null,
    usedCount: 0,
    usedBy: [],
    isActive: payload.isActive !== undefined ? Boolean(payload.isActive) : true,
    createdAt: new Date(),
  };

  const adminOid = parseObjectId(adminUserId, "admin ID");
  await users.updateOne({ _id: adminOid }, { $push: { coupons: coupon } });

  return serializeCoupon(coupon, adminOid);
}

export async function toggleCouponStatus(code, isActive) {
  const users = getCollection(COLLECTIONS.USERS);
  const normalized = normalizeCode(code);
  const res = await users.findOneAndUpdate(
    { "coupons.code": normalized },
    { $set: { "coupons.$.isActive": Boolean(isActive) } },
    { returnDocument: "after", projection: { coupons: 1 } }
  );
  if (!res) throw new AppError("Coupon not found.", 404, "COUPON_NOT_FOUND");
  const updated = (res.coupons || []).find((c) => c.code === normalized);
  return serializeCoupon(updated, res._id);
}

export async function deleteCoupon(code) {
  const users = getCollection(COLLECTIONS.USERS);
  const normalized = normalizeCode(code);
  const res = await users.updateOne(
    { "coupons.code": normalized },
    { $pull: { coupons: { code: normalized } } }
  );
  if (res.matchedCount === 0) throw new AppError("Coupon not found.", 404, "COUPON_NOT_FOUND");
  return { deleted: true, code: normalized };
}

export async function validateCouponForBuyer({ code, orderAmount, buyerId }) {
  const normalized = normalizeCode(code);
  if (!normalized) return null;

  const users = getCollection(COLLECTIONS.USERS);
  const adminDoc = await users.findOne(
    { "coupons.code": normalized },
    { projection: { coupons: { $elemMatch: { code: normalized } } } }
  );

  const coupon = adminDoc?.coupons?.[0];
  if (!coupon) {
    throw new AppError("Invalid coupon code.", 400, "COUPON_INVALID");
  }
  if (!coupon.isActive) {
    throw new AppError("This coupon is currently inactive.", 400, "COUPON_INACTIVE");
  }
  if (coupon.expiresAt && new Date(coupon.expiresAt).getTime() < Date.now()) {
    throw new AppError("This coupon has expired.", 400, "COUPON_EXPIRED");
  }
  if (coupon.usageLimit !== null && coupon.usageLimit !== undefined && coupon.usedCount >= coupon.usageLimit) {
    throw new AppError("This coupon has reached its maximum usage limit.", 400, "COUPON_LIMIT_REACHED");
  }
  if (Array.isArray(coupon.usedBy) && coupon.usedBy.includes(String(buyerId))) {
    throw new AppError("You have already used this coupon.", 400, "COUPON_ALREADY_USED");
  }
  if (orderAmount < (coupon.minOrderAmount || 0)) {
    throw new AppError(
      `Minimum order amount of $${Number(coupon.minOrderAmount).toFixed(2)} required for this coupon.`,
      400,
      "COUPON_MIN_ORDER"
    );
  }

  let discount = 0;
  if (coupon.discountType === "percent") {
    discount = (orderAmount * coupon.discountValue) / 100;
    if (coupon.maxDiscountAmount) {
      discount = Math.min(discount, coupon.maxDiscountAmount);
    }
  } else {
    discount = coupon.discountValue;
  }

  // Never allow coupon to exceed order amount (leave at least $1.00 for SSLCommerz sandbox min)
  discount = roundMoney(Math.min(discount, Math.max(0, orderAmount - 1)));

  return {
    code: coupon.code,
    discountType: coupon.discountType,
    discountValue: coupon.discountValue,
    discountAmount: discount,
    description: coupon.description || "",
  };
}

export async function markCouponUsed(code, buyerId) {
  if (!code || !buyerId) return;
  const users = getCollection(COLLECTIONS.USERS);
  const normalized = normalizeCode(code);
  const buyerStr = String(buyerId);

  await users.updateOne(
    {
      coupons: {
        $elemMatch: {
          code: normalized,
          usedBy: { $ne: buyerStr },
        },
      },
    },
    {
      $inc: { "coupons.$.usedCount": 1 },
      $addToSet: { "coupons.$.usedBy": buyerStr },
    }
  );
}
