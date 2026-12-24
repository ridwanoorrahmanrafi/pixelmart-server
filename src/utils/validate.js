import { ObjectId } from "mongodb";
import { AppError } from "./response.js";

export function parseObjectId(value, label = "ID") {
  if (!value || !ObjectId.isValid(String(value))) {
    throw new AppError(`Invalid ${label}.`, 400, "INVALID_ID");
  }
  return new ObjectId(String(value));
}

export function isValidHttpUrl(value) {
  if (!value) return false;
  try {
    const parsed = new URL(String(value));
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function sanitizeStringArray(input, { maxItems = 12, maxLen = 40 } = {}) {
  const arr = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(",")
      : [];
  const seen = new Set();
  const out = [];
  for (const raw of arr) {
    const cleaned = String(raw || "").trim().slice(0, maxLen);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function sanitizeUserPublic(userDoc) {
  if (!userDoc) return null;
  const sellerProfile = userDoc.sellerProfile
    ? {
        storeName: userDoc.sellerProfile.storeName || "",
        storeDescription: userDoc.sellerProfile.storeDescription || "",
        contactEmail: userDoc.sellerProfile.contactEmail || "",
        contactPhone: userDoc.sellerProfile.contactPhone || "",
        portfolioUrl: userDoc.sellerProfile.portfolioUrl || "",
        applicationStatus: userDoc.sellerProfile.applicationStatus || "none",
        rejectionReason: userDoc.sellerProfile.rejectionReason || "",
        submittedAt: userDoc.sellerProfile.submittedAt || null,
        reviewedAt: userDoc.sellerProfile.reviewedAt || null,
        verificationStatus: userDoc.sellerProfile.verificationStatus || "none",
        verificationNote: userDoc.sellerProfile.verificationNote || "",
        verifiedAt: userDoc.sellerProfile.verifiedAt || null,
      }
    : null;

  return {
    id: String(userDoc._id),
    name: userDoc.name || "",
    email: userDoc.email || "",
    image: userDoc.image || "",
    role: userDoc.role || "buyer",
    status: userDoc.status || "active",
    phone: userDoc.phone || "",
    bio: userDoc.bio || "",
    wishlist: Array.isArray(userDoc.wishlist) ? userDoc.wishlist : [],
    sellerProfile,
    createdAt: userDoc.createdAt || null,
    updatedAt: userDoc.updatedAt || null,
  };
}
