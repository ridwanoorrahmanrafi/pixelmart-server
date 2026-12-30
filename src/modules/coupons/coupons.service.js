import { COLLECTIONS, getCollection } from "../../config/db.js";
import { AppError, roundMoney } from "../../utils/response.js";

/**
 * Optional 3: Coupons embedded in Admin `users.coupons[]` to strictly preserve 6 core collections.
 */
async function findAdminDoc() {
  const admin = await getCollection(COLLECTIONS.USERS).findOne(
    { role: "admin" },
    { sort: { createdAt: 1 } }
  );
  if (!admin) throw new AppError("Admin store not initialized.", 500, "ADMIN_MISSING");
  return admin;
}

export async function listAdminCoupons() {
  const admin = await findAdminDoc();
  const list = Array.isArray(admin.coupons) ? admin.coupons : [];
  return list
    .map((c) => ({
      code: c.code,
      description: c.description || "",
      discountType: c.discountType,
      discountValue: roundMoney(c.discountValue),
      minOrderAmount: roundMoney(c.minOrderAmount || 0),
      maxDiscountAmount: c.maxDiscountAmount !== null && c.maxDiscountAmount !== undefined ? roundMoney(c.maxDiscountAmount) : null,
      expiresAt: c.expiresAt || null,
      usageLimit: c.usageLimit || null,
      usedCount: c.usedCount || 0,
      isActive: Boolean(c.isActive),
      createdAt: c.createdAt || null,
    }))
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
}

export async function createAdminCoupon(payload) {
  const code = String(payload.code || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
  if (code.length < 3 || code.length > 24) {
    throw new AppError("Coupon code must be 3–24 alphanumeric characters.", 400, "INVALID_COUPON_CODE");
  }
  const discountType = payload.discountType === "fixed" ? "fixed" : "percent";
  const discountValue = roundMoney(Number(payload.discountValue));
  if (!Number.isFinite(discountValue) || discountValue <= 0) {
    throw new AppError("Discount value must be greater than zero.", 400, "INVALID_DISCOUNT");
  }
  if (discountType === "percent" && discountValue > 90) {
    throw new AppError("Percentage discount cannot exceed 90%.", 400, "INVALID_DISCOUNT");
  }

  const admin = await findAdminDoc();
  const existing = (admin.coupons || []).find((c) => c.code === code);
  if (existing) throw new AppError(`Coupon "${code}" already exists.`, 409, "COUPON_EXISTS");

  const coupon = {
    code,
    description: String(payload.description || "").trim().slice(0, 160),
    discountType,
    discountValue,
    minOrderAmount: Math.max(0, roundMoney(Number(payload.minOrderAmount) || 0)),
    maxDiscountAmount:
      payload.maxDiscountAmount !== undefined && payload.maxDiscountAmount !== "" && payload.maxDiscountAmount !== null
        ? Math.max(0, roundMoney(Number(payload.maxDiscountAmount)))
        : null,
    expiresAt: payload.expiresAt ? new Date(payload.expiresAt) : null,
    usageLimit: payload.usageLimit ? Math.max(1, Math.floor(Number(payload.usageLimit))) : null,
    usedCount: 0,
    usedBy: [],
    isActive: true,
    createdAt: new Date(),
  };

  await getCollection(COLLECTIONS.USERS).updateOne({ _id: admin._id }, { $push: { coupons: coupon } });
  return coupon;
}

export async function toggleOrDeleteAdminCoupon(codeParam, { isActive, remove = false }) {
  const code = String(codeParam || "").trim().toUpperCase();
  const admin = await findAdminDoc();
  const exists = (admin.coupons || []).some((c) => c.code === code);
  if (!exists) throw new AppError("Coupon not found.", 404, "COUPON_NOT_FOUND");

  const users = getCollection(COLLECTIONS.USERS);
  if (remove) {
    await users.updateOne({ _id: admin._id }, { $pull: { coupons: { code } } });
    return { code, deleted: true };
  }

  await users.updateOne(
    { _id: admin._id, "coupons.code": code },
    { $set: { "coupons.$.isActive": Boolean(isActive) } }
  );
  return { code, isActive: Boolean(isActive) };
}

export async function validateCouponForOrder(codeInput, orderAmount, buyerId) {
  const code = String(codeInput || "").trim().toUpperCase();
  if (!code) return null;

  const admin = await getCollection(COLLECTIONS.USERS).findOne(
    { role: "admin", "coupons.code": code },
    { projection: { coupons: 1 } }
  );
  const coupon = admin?.coupons?.find((c) => c.code === code);
  if (!coupon || !coupon.isActive) {
    throw new AppError("Coupon code is invalid or inactive.", 400, "COUPON_INVALID");
  }
  if (coupon.expiresAt && new Date(coupon.expiresAt) < new Date()) {
    throw new AppError("This coupon has expired.", 400, "COUPON_EXPIRED");
  }
  if (coupon.usageLimit && (coupon.usedCount || 0) >= coupon.usageLimit) {
    throw new AppError("This coupon has reached its usage limit.", 400, "COUPON_EXHAUSTED");
  }
  if (buyerId && Array.isArray(coupon.usedBy) && coupon.usedBy.includes(String(buyerId))) {
    throw new AppError("You have already redeemed this coupon.", 400, "COUPON_ALREADY_USED");
  }
  if (orderAmount < (coupon.minOrderAmount || 0)) {
    throw new AppError(
      `Minimum order amount of $${Number(coupon.minOrderAmount).toFixed(2)} required for ${code}.`,
      400,
      "COUPON_MIN_ORDER"
    );
  }

  let discount =
    coupon.discountType === "fixed"
      ? coupon.discountValue
      : (orderAmount * coupon.discountValue) / 100;
  if (coupon.maxDiscountAmount && discount > coupon.maxDiscountAmount) {
    discount = coupon.maxDiscountAmount;
  }
  discount = Math.min(roundMoney(discount), roundMoney(Math.max(0, orderAmount - 0.5)));

  return {
    code: coupon.code,
    discountAmount: discount,
    description: coupon.description || "",
  };
}

export async function markCouponUsed(code, buyerId) {
  if (!code) return;
  const users = getCollection(COLLECTIONS.USERS);
  const admin = await users.findOne({ role: "admin", "coupons.code": code }, { projection: { _id: 1 } });
  if (!admin) return;
  await users.updateOne(
    { _id: admin._id, "coupons.code": code },
    {
      $inc: { "coupons.$.usedCount": 1 },
      $addToSet: { "coupons.$.usedBy": String(buyerId) },
    }
  );
}
