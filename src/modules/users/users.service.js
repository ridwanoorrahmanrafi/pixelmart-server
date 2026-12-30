import { ObjectId } from "mongodb";
import { COLLECTIONS, getCollection } from "../../config/db.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import { AppError, escapeRegex } from "../../utils/response.js";
import { isValidHttpUrl, parseObjectId, sanitizeUserPublic } from "../../utils/validate.js";

const VALID_ROLES = ["buyer", "seller", "admin"];

export async function syncFirebaseUser(firebaseDecoded, payload = {}) {
  const users = getCollection(COLLECTIONS.USERS);
  const uid = String(firebaseDecoded.uid || "").trim();
  const email = String(firebaseDecoded.email || "").trim().toLowerCase();

  if (!uid || !email) {
    throw new AppError("Firebase token is missing user identity or email.", 400, "INVALID_FIREBASE_USER");
  }

  let existing = await users.findOne({ firebaseUid: uid });

  if (!existing) {
    const byEmail = await users.findOne({ email });
    if (byEmail) {
      if (byEmail.firebaseUid && byEmail.firebaseUid !== uid) {
        throw new AppError("This email is already linked to another authentication account.", 409, "EMAIL_CONFLICT");
      }
      const patch = { firebaseUid: uid, updatedAt: new Date() };
      if (!byEmail.image && (payload.image || firebaseDecoded.picture)) {
        patch.image = String(payload.image || firebaseDecoded.picture).trim();
      }
      existing = await users.findOneAndUpdate({ _id: byEmail._id }, { $set: patch }, { returnDocument: "after" });
    }
  }

  if (existing) {
    if (existing.status === "blocked") {
      throw new AppError(
        "Your account has been blocked by an administrator. Contact support for assistance.",
        403,
        "ACCOUNT_BLOCKED"
      );
    }
    return sanitizeUserPublic(existing);
  }

  // Strictly default new accounts to Buyer role (never trust client-provided role or status)
  const rawName = String(payload.name || firebaseDecoded.name || email.split("@")[0] || "PixelMart Buyer").trim();
  const rawImage = String(payload.image || firebaseDecoded.picture || "/assets/avatars/buyer-1.svg").trim();
  const now = new Date();

  const newDoc = {
    firebaseUid: uid,
    name: rawName.slice(0, 80),
    email,
    image: isValidHttpUrl(rawImage) || rawImage.startsWith("/") ? rawImage : "/assets/avatars/buyer-1.svg",
    role: "buyer",
    status: "active",
    phone: "",
    bio: "",
    wishlist: [],
    sellerProfile: {
      storeName: "",
      storeDescription: "",
      contactEmail: "",
      contactPhone: "",
      portfolioUrl: "",
      applicationStatus: "none",
      rejectionReason: "",
      submittedAt: null,
      reviewedAt: null,
      verificationStatus: "none",
      verificationNote: "",
      verifiedAt: null,
    },
    createdAt: now,
    updatedAt: now,
  };

  try {
    const res = await users.insertOne(newDoc);
    return sanitizeUserPublic({ ...newDoc, _id: res.insertedId });
  } catch (err) {
    // Handle concurrent /api/users/sync calls (e.g. Firebase onAuthStateChanged + getRedirectResult firing together)
    if (err?.code === 11000) {
      const concurrent =
        (await users.findOne({ firebaseUid: uid })) ||
        (await users.findOne({ email }));
      if (concurrent) {
        if (concurrent.firebaseUid && concurrent.firebaseUid !== uid) {
          throw new AppError("This email is already linked to another authentication account.", 409, "EMAIL_CONFLICT");
        }
        if (concurrent.status === "blocked") {
          throw new AppError(
            "Your account has been blocked by an administrator. Contact support for assistance.",
            403,
            "ACCOUNT_BLOCKED"
          );
        }
        if (!concurrent.firebaseUid) {
          const linked = await users.findOneAndUpdate(
            { _id: concurrent._id },
            { $set: { firebaseUid: uid, updatedAt: new Date() } },
            { returnDocument: "after" }
          );
          return sanitizeUserPublic(linked || concurrent);
        }
        return sanitizeUserPublic(concurrent);
      }
    }
    throw err;
  }
}

export async function getUserById(userId) {
  const oid = parseObjectId(userId, "user ID");
  const user = await getCollection(COLLECTIONS.USERS).findOne({ _id: oid });
  if (!user) throw new AppError("User not found.", 404, "USER_NOT_FOUND");
  return sanitizeUserPublic(user);
}

export async function updateOwnProfile(userId, payload) {
  const oid = parseObjectId(userId, "user ID");
  const update = { updatedAt: new Date() };

  if (payload.name !== undefined) {
    const name = String(payload.name).trim();
    if (name.length < 2) throw new AppError("Name must be at least 2 characters.", 400, "INVALID_NAME");
    update.name = name.slice(0, 80);
  }
  if (payload.image !== undefined) {
    const img = String(payload.image).trim();
    if (img && !isValidHttpUrl(img) && !img.startsWith("/")) {
      throw new AppError("Profile image must be a valid HTTP/HTTPS URL.", 400, "INVALID_IMAGE_URL");
    }
    update.image = img;
  }
  if (payload.phone !== undefined) update.phone = String(payload.phone).trim().slice(0, 30);
  if (payload.bio !== undefined) update.bio = String(payload.bio).trim().slice(0, 500);

  const updated = await getCollection(COLLECTIONS.USERS).findOneAndUpdate(
    { _id: oid },
    { $set: update },
    { returnDocument: "after" }
  );
  if (!updated) throw new AppError("User not found.", 404, "USER_NOT_FOUND");
  return sanitizeUserPublic(updated);
}

export async function getWishlistProducts(userId) {
  const oid = parseObjectId(userId, "user ID");
  const user = await getCollection(COLLECTIONS.USERS).findOne({ _id: oid }, { projection: { wishlist: 1 } });
  const ids = (user?.wishlist || []).filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
  if (ids.length === 0) return [];

  const docs = await getCollection(COLLECTIONS.PRODUCTS)
    .find({ _id: { $in: ids }, status: "approved" })
    .toArray();

  return docs.map((d) => ({
    id: String(d._id),
    slug: d.slug,
    title: d.title,
    categoryName: d.categoryName,
    thumbnailUrl: d.thumbnailUrl,
    price: d.price,
    discountPrice: d.discountPrice,
    effectivePrice: d.effectivePrice ?? d.discountPrice ?? d.price,
    fileType: d.fileType,
    sellerId: d.sellerId,
    sellerName: d.sellerName,
    sellerVerified: Boolean(d.sellerVerified),
    ratingAvg: d.ratingAvg || 0,
    ratingCount: d.ratingCount || 0,
    totalSales: d.totalSales || 0,
  }));
}

export async function toggleWishlistProduct(userId, productId) {
  const userOid = parseObjectId(userId, "user ID");
  const prodOid = parseObjectId(productId, "product ID");
  const product = await getCollection(COLLECTIONS.PRODUCTS).findOne({ _id: prodOid, status: "approved" });
  if (!product) throw new AppError("Approved product not found.", 404, "PRODUCT_NOT_FOUND");

  const users = getCollection(COLLECTIONS.USERS);
  const user = await users.findOne({ _id: userOid }, { projection: { wishlist: 1 } });
  const prodIdStr = String(prodOid);
  const exists = Array.isArray(user?.wishlist) && user.wishlist.includes(prodIdStr);

  if (exists) {
    await users.updateOne({ _id: userOid }, { $pull: { wishlist: prodIdStr }, $set: { updatedAt: new Date() } });
    return { productId: prodIdStr, wishlisted: false };
  }

  await users.updateOne({ _id: userOid }, { $addToSet: { wishlist: prodIdStr }, $set: { updatedAt: new Date() } });
  return { productId: prodIdStr, wishlisted: true };
}

export async function submitSellerApplication(user, payload) {
  if (user.role === "admin") throw new AppError("Admin accounts cannot submit seller applications.", 400, "INVALID_ROLE");
  if (user.role === "seller") throw new AppError("Your account is already an approved Seller.", 400, "ALREADY_SELLER");

  const storeName = String(payload.storeName || "").trim();
  const storeDescription = String(payload.storeDescription || "").trim();
  const contactEmail = String(payload.contactEmail || user.email || "").trim();
  const contactPhone = String(payload.contactPhone || "").trim();
  const portfolioUrl = String(payload.portfolioUrl || "").trim();

  if (storeName.length < 3 || storeName.length > 60) {
    throw new AppError("Store name must be between 3 and 60 characters.", 400, "INVALID_STORE_NAME");
  }
  if (storeDescription.length < 15 || storeDescription.length > 600) {
    throw new AppError("Store description must be between 15 and 600 characters.", 400, "INVALID_STORE_DESC");
  }
  if (portfolioUrl && !isValidHttpUrl(portfolioUrl)) {
    throw new AppError("Portfolio URL must be a valid HTTP/HTTPS link.", 400, "INVALID_PORTFOLIO_URL");
  }

  const updated = await getCollection(COLLECTIONS.USERS).findOneAndUpdate(
    { _id: parseObjectId(user.id, "user ID") },
    {
      $set: {
        "sellerProfile.storeName": storeName,
        "sellerProfile.storeDescription": storeDescription,
        "sellerProfile.contactEmail": contactEmail,
        "sellerProfile.contactPhone": contactPhone,
        "sellerProfile.portfolioUrl": portfolioUrl,
        "sellerProfile.applicationStatus": "pending",
        "sellerProfile.rejectionReason": "",
        "sellerProfile.submittedAt": new Date(),
        updatedAt: new Date(),
      },
    },
    { returnDocument: "after" }
  );
  return sanitizeUserPublic(updated);
}

export async function submitSellerVerification(user, payload) {
  if (user.role !== "seller") throw new AppError("Only approved Sellers can request verification.", 403, "SELLER_REQUIRED");
  const note = String(payload.verificationNote || "").trim();
  const portfolioUrl = String(payload.portfolioUrl || "").trim();
  if (note.length < 10) throw new AppError("Please provide verification details (10+ characters).", 400, "INVALID_NOTE");
  if (portfolioUrl && !isValidHttpUrl(portfolioUrl)) {
    throw new AppError("Portfolio/identity reference URL must be valid.", 400, "INVALID_URL");
  }

  const update = {
    "sellerProfile.verificationStatus": "pending",
    "sellerProfile.verificationNote": note.slice(0, 500),
    updatedAt: new Date(),
  };
  if (portfolioUrl) update["sellerProfile.portfolioUrl"] = portfolioUrl;

  const updated = await getCollection(COLLECTIONS.USERS).findOneAndUpdate(
    { _id: parseObjectId(user.id, "user ID") },
    { $set: update },
    { returnDocument: "after" }
  );
  return sanitizeUserPublic(updated);
}

export async function listFeaturedCreators(limit = 6) {
  const rows = await getCollection(COLLECTIONS.USERS)
    .aggregate([
      { $match: { role: "seller", status: "active" } },
      {
        $lookup: {
          from: COLLECTIONS.PRODUCTS,
          let: { sellerId: { $toString: "$_id" } },
          pipeline: [
            { $match: { $expr: { $and: [{ $eq: ["$sellerId", "$$sellerId"] }, { $eq: ["$status", "approved"] }] } } },
            {
              $group: {
                _id: null,
                productCount: { $sum: 1 },
                totalSales: { $sum: "$totalSales" },
                avgRating: { $avg: "$ratingAvg" },
              },
            },
          ],
          as: "stats",
        },
      },
      {
        $addFields: {
          productCount: { $ifNull: [{ $arrayElemAt: ["$stats.productCount", 0] }, 0] },
          totalSales: { $ifNull: [{ $arrayElemAt: ["$stats.totalSales", 0] }, 0] },
          avgRating: { $ifNull: [{ $arrayElemAt: ["$stats.avgRating", 0] }, 0] },
        },
      },
      { $sort: { productCount: -1, totalSales: -1 } },
      { $limit: Math.min(limit, 12) },
      { $project: { name: 1, image: 1, bio: 1, sellerProfile: 1, productCount: 1, totalSales: 1, avgRating: 1 } },
    ])
    .toArray();

  return rows.map((u) => ({
    id: String(u._id),
    displayName: u.sellerProfile?.storeName || u.name,
    ownerName: u.name,
    image: u.image || "",
    bio: u.sellerProfile?.storeDescription || u.bio || "",
    isVerified: u.sellerProfile?.verificationStatus === "approved",
    productCount: u.productCount || 0,
    totalSales: u.totalSales || 0,
    avgRating: Math.round((u.avgRating || 0) * 10) / 10,
  }));
}

export async function getPublicSellerProfile(sellerId) {
  const oid = parseObjectId(sellerId, "seller ID");
  const user = await getCollection(COLLECTIONS.USERS).findOne(
    { _id: oid, role: "seller", status: "active" },
    { projection: { name: 1, image: 1, bio: 1, sellerProfile: 1, createdAt: 1 } }
  );
  if (!user) throw new AppError("Creator profile not found.", 404, "SELLER_NOT_FOUND");

  const products = await getCollection(COLLECTIONS.PRODUCTS)
    .find({ sellerId: String(oid), status: "approved" })
    .sort({ totalSales: -1, createdAt: -1 })
    .toArray();

  return {
    creator: {
      id: String(user._id),
      displayName: user.sellerProfile?.storeName || user.name,
      ownerName: user.name,
      image: user.image || "",
      bio: user.sellerProfile?.storeDescription || user.bio || "",
      portfolioUrl: user.sellerProfile?.portfolioUrl || "",
      contactEmail: user.sellerProfile?.contactEmail || "",
      isVerified: user.sellerProfile?.verificationStatus === "approved",
      memberSince: user.createdAt || null,
      productCount: products.length,
    },
    products: products.map((p) => ({
      id: String(p._id),
      slug: p.slug,
      title: p.title,
      categoryName: p.categoryName,
      thumbnailUrl: p.thumbnailUrl,
      price: p.price,
      discountPrice: p.discountPrice,
      effectivePrice: p.effectivePrice ?? p.discountPrice ?? p.price,
      fileType: p.fileType,
      sellerId: p.sellerId,
      sellerName: p.sellerName,
      sellerVerified: user.sellerProfile?.verificationStatus === "approved",
      ratingAvg: p.ratingAvg || 0,
      ratingCount: p.ratingCount || 0,
      totalSales: p.totalSales || 0,
    })),
  };
}

export async function listAdminUsers(query) {
  const users = getCollection(COLLECTIONS.USERS);
  const { page, limit, skip } = parsePagination(query, { defaultLimit: 12, maxLimit: 50 });

  const filter = {};
  if (query.role && VALID_ROLES.includes(query.role)) filter.role = query.role;
  if (query.status && ["active", "blocked"].includes(query.status)) filter.status = query.status;
  if (query.search) {
    const rx = new RegExp(escapeRegex(String(query.search).trim()), "i");
    filter.$or = [{ name: rx }, { email: rx }];
  }

  const [rows, total] = await Promise.all([
    users.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    users.countDocuments(filter),
  ]);

  return { items: rows.map(sanitizeUserPublic), meta: buildPaginationMeta({ total, page, limit }) };
}

export async function updateAdminUserRole(targetUserId, newRole) {
  if (!VALID_ROLES.includes(newRole)) throw new AppError("Role must be buyer, seller, or admin.", 400, "INVALID_ROLE");
  const users = getCollection(COLLECTIONS.USERS);
  const targetOid = parseObjectId(targetUserId, "user ID");
  const target = await users.findOne({ _id: targetOid });
  if (!target) throw new AppError("User not found.", 404, "USER_NOT_FOUND");

  if (target.role === "admin" && newRole !== "admin") {
    const otherActiveAdmins = await users.countDocuments({ role: "admin", status: "active", _id: { $ne: targetOid } });
    if (otherActiveAdmins === 0) {
      throw new AppError("Cannot demote the only active Admin account.", 400, "LAST_ADMIN_PROTECTED");
    }
  }

  const update = { role: newRole, updatedAt: new Date() };
  if (newRole === "seller" && target.sellerProfile?.applicationStatus !== "approved") {
    update["sellerProfile.applicationStatus"] = "approved";
    update["sellerProfile.reviewedAt"] = new Date();
  }

  const updated = await users.findOneAndUpdate({ _id: targetOid }, { $set: update }, { returnDocument: "after" });
  return sanitizeUserPublic(updated);
}

export async function updateAdminUserStatus(targetUserId, newStatus) {
  if (!["active", "blocked"].includes(newStatus)) {
    throw new AppError("Status must be active or blocked.", 400, "INVALID_STATUS");
  }
  const users = getCollection(COLLECTIONS.USERS);
  const targetOid = parseObjectId(targetUserId, "user ID");
  const target = await users.findOne({ _id: targetOid });
  if (!target) throw new AppError("User not found.", 404, "USER_NOT_FOUND");

  if (target.role === "admin" && newStatus === "blocked") {
    const otherActiveAdmins = await users.countDocuments({ role: "admin", status: "active", _id: { $ne: targetOid } });
    if (otherActiveAdmins === 0) {
      throw new AppError("Cannot block the only active Admin account.", 400, "LAST_ADMIN_PROTECTED");
    }
  }

  const updated = await users.findOneAndUpdate(
    { _id: targetOid },
    { $set: { status: newStatus, updatedAt: new Date() } },
    { returnDocument: "after" }
  );
  return sanitizeUserPublic(updated);
}

export async function listSellerApplications(query = {}) {
  const filter = {
    $or: [
      { "sellerProfile.applicationStatus": { $in: ["pending", "approved", "rejected"] } },
      { "sellerProfile.verificationStatus": { $in: ["pending", "approved", "rejected"] } },
    ],
  };
  if (query.status && ["pending", "approved", "rejected"].includes(query.status)) {
    filter.$or = [
      { "sellerProfile.applicationStatus": query.status },
      { "sellerProfile.verificationStatus": query.status },
    ];
  }

  const rows = await getCollection(COLLECTIONS.USERS)
    .find(filter)
    .sort({ "sellerProfile.submittedAt": -1, updatedAt: -1 })
    .toArray();
  return rows.map(sanitizeUserPublic);
}

export async function reviewSellerApplication(targetUserId, { action, rejectionReason = "" }) {
  if (!["approve", "reject"].includes(action)) throw new AppError("Action must be approve or reject.", 400, "INVALID_ACTION");
  const users = getCollection(COLLECTIONS.USERS);
  const targetOid = parseObjectId(targetUserId, "user ID");
  const target = await users.findOne({ _id: targetOid });
  if (!target) throw new AppError("User not found.", 404, "USER_NOT_FOUND");

  const now = new Date();
  const update =
    action === "approve"
      ? {
          role: "seller",
          "sellerProfile.applicationStatus": "approved",
          "sellerProfile.rejectionReason": "",
          "sellerProfile.reviewedAt": now,
          updatedAt: now,
        }
      : {
          "sellerProfile.applicationStatus": "rejected",
          "sellerProfile.rejectionReason": String(rejectionReason || "Application did not meet seller guidelines.").trim(),
          "sellerProfile.reviewedAt": now,
          updatedAt: now,
        };

  const updated = await users.findOneAndUpdate({ _id: targetOid }, { $set: update }, { returnDocument: "after" });
  return sanitizeUserPublic(updated);
}

export async function reviewSellerVerification(targetUserId, { action }) {
  if (!["approve", "reject"].includes(action)) throw new AppError("Action must be approve or reject.", 400, "INVALID_ACTION");
  const targetOid = parseObjectId(targetUserId, "user ID");
  const isApproved = action === "approve";
  const now = new Date();

  const updated = await getCollection(COLLECTIONS.USERS).findOneAndUpdate(
    { _id: targetOid, role: "seller" },
    {
      $set: {
        "sellerProfile.verificationStatus": isApproved ? "approved" : "rejected",
        "sellerProfile.verifiedAt": isApproved ? now : null,
        updatedAt: now,
      },
    },
    { returnDocument: "after" }
  );
  if (!updated) throw new AppError("Seller not found.", 404, "SELLER_NOT_FOUND");

  await getCollection(COLLECTIONS.PRODUCTS).updateMany(
    { sellerId: String(targetOid) },
    { $set: { sellerVerified: isApproved } }
  );
  return sanitizeUserPublic(updated);
}
