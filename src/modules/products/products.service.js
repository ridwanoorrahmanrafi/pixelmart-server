import crypto from "node:crypto";
import fs from "node:fs";
import { ObjectId } from "mongodb";
import { COLLECTIONS, getCollection } from "../../config/db.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import { AppError, escapeRegex, roundMoney, slugify } from "../../utils/response.js";
import { formatFileSize, resolvePrivateFilePath } from "../../utils/uploadPath.js";
import { isValidHttpUrl, parseObjectId, sanitizeStringArray } from "../../utils/validate.js";

function serializeProduct(doc, { includePrivate = false } = {}) {
  const effectivePrice =
    doc.discountPrice !== null && doc.discountPrice !== undefined && doc.discountPrice < doc.price
      ? doc.discountPrice
      : doc.price;

  const base = {
    id: String(doc._id),
    title: doc.title,
    slug: doc.slug,
    shortDescription: doc.shortDescription || "",
    fullDescription: doc.fullDescription || "",
    categoryId: doc.categoryId || "",
    categoryName: doc.categoryName || "Uncategorized",
    sellerId: doc.sellerId || "",
    sellerName: doc.sellerName || "PixelMart Creator",
    sellerVerified: Boolean(doc.sellerVerified),
    thumbnailUrl: doc.thumbnailUrl || "",
    previewImages: Array.isArray(doc.previewImages) ? doc.previewImages : [],
    price: roundMoney(doc.price),
    discountPrice:
      doc.discountPrice !== null && doc.discountPrice !== undefined
        ? roundMoney(doc.discountPrice)
        : null,
    effectivePrice: roundMoney(effectivePrice),
    fileType: doc.fileType || "ZIP",
    fileSize: doc.fileSize || "0 KB",
    fileSizeBytes: doc.fileSizeBytes || 0,
    originalFileName: doc.originalFileName || "",
    tags: Array.isArray(doc.tags) ? doc.tags : [],
    software: Array.isArray(doc.software) ? doc.software : [],
    status: doc.status || "pending",
    rejectionReason: doc.rejectionReason || "",
    totalSales: doc.totalSales || 0,
    ratingAvg: roundMoney(doc.ratingAvg || 0),
    ratingCount: doc.ratingCount || 0,
    isFeatured: Boolean(doc.isFeatured),
    version: doc.version || "1.0.0",
    updateHistory: Array.isArray(doc.updateHistory) ? doc.updateHistory : [],
    lastUpdatedAt: doc.lastUpdatedAt || doc.updatedAt || doc.createdAt || null,
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };

  if (includePrivate) {
    base.storageKey = doc.storageKey || "";
  }
  return base;
}

export async function listPublicProducts(query) {
  const products = getCollection(COLLECTIONS.PRODUCTS);
  const { page, limit, skip } = parsePagination(query, { defaultLimit: 9, maxLimit: 36 });

  const filter = { status: "approved" };

  // Search by name, description, tags, software, creator, category
  const search = String(query.search || query.q || "").trim();
  if (search) {
    const safeRx = new RegExp(escapeRegex(search), "i");
    filter.$or = [
      { title: safeRx },
      { shortDescription: safeRx },
      { fullDescription: safeRx },
      { tags: safeRx },
      { software: safeRx },
      { sellerName: safeRx },
      { categoryName: safeRx },
    ];
  }

  // Category filter (supports categoryId or slug/name)
  const category = String(query.category || "").trim();
  if (category && category !== "all") {
    if (ObjectId.isValid(category)) {
      filter.categoryId = category;
    } else {
      const catDoc = await getCollection(COLLECTIONS.CATEGORIES).findOne({
        $or: [{ slug: category.toLowerCase() }, { name: new RegExp(`^${escapeRegex(category)}$`, "i") }],
      });
      if (catDoc) {
        filter.categoryId = String(catDoc._id);
      } else {
        filter.categoryName = new RegExp(escapeRegex(category), "i");
      }
    }
  }

  // Price range filter (uses effectivePrice = discountPrice ?? price)
  const minPrice = query.minPrice !== undefined && query.minPrice !== "" ? Number(query.minPrice) : null;
  const maxPrice = query.maxPrice !== undefined && query.maxPrice !== "" ? Number(query.maxPrice) : null;
  if ((minPrice !== null && Number.isFinite(minPrice)) || (maxPrice !== null && Number.isFinite(maxPrice))) {
    filter.effectivePrice = {};
    if (minPrice !== null && Number.isFinite(minPrice) && minPrice >= 0) filter.effectivePrice.$gte = minPrice;
    if (maxPrice !== null && Number.isFinite(maxPrice) && maxPrice >= 0) filter.effectivePrice.$lte = maxPrice;
    if (Object.keys(filter.effectivePrice).length === 0) delete filter.effectivePrice;
  }

  // Rating filter
  const minRating = query.minRating !== undefined && query.minRating !== "" ? Number(query.minRating) : null;
  if (minRating !== null && Number.isFinite(minRating) && minRating > 0) {
    filter.ratingAvg = { $gte: minRating };
  }

  // File type filter
  const fileType = String(query.fileType || "").trim().toUpperCase();
  if (fileType && fileType !== "ALL") {
    filter.fileType = fileType;
  }

  // Seller filter (for public creator page)
  if (query.sellerId && ObjectId.isValid(String(query.sellerId))) {
    filter.sellerId = String(query.sellerId);
  }

  // Sorting
  let sort = { createdAt: -1 };
  switch (String(query.sort || "newest")) {
    case "price_asc":
      sort = { effectivePrice: 1, createdAt: -1 };
      break;
    case "price_desc":
      sort = { effectivePrice: -1, createdAt: -1 };
      break;
    case "popular":
    case "best_selling":
      sort = { totalSales: -1, ratingAvg: -1, createdAt: -1 };
      break;
    case "rating":
      sort = { ratingAvg: -1, ratingCount: -1, createdAt: -1 };
      break;
    case "newest":
    default:
      sort = { createdAt: -1 };
      break;
  }

  const [items, total, fileTypes] = await Promise.all([
    products.find(filter).sort(sort).skip(skip).limit(limit).toArray(),
    products.countDocuments(filter),
    products.distinct("fileType", { status: "approved" }),
  ]);

  return {
    items: items.map((doc) => serializeProduct(doc)),
    meta: buildPaginationMeta({ total, page, limit }),
    availableFileTypes: fileTypes.filter(Boolean).sort(),
  };
}

export async function getHomeCollections() {
  const products = getCollection(COLLECTIONS.PRODUCTS);
  const [featured, trending, recent] = await Promise.all([
    // Explicitly limited to 6 approved products using MongoDB limit
    products.find({ status: "approved" }).sort({ isFeatured: -1, ratingAvg: -1, createdAt: -1 }).limit(6).toArray(),
    products.find({ status: "approved" }).sort({ totalSales: -1, ratingAvg: -1 }).limit(6).toArray(),
    products.find({ status: "approved" }).sort({ createdAt: -1 }).limit(4).toArray(),
  ]);

  return {
    featured: featured.map((d) => serializeProduct(d)),
    trending: trending.map((d) => serializeProduct(d)),
    recent: recent.map((d) => serializeProduct(d)),
  };
}

export async function getFeaturedProducts() {
  const products = getCollection(COLLECTIONS.PRODUCTS);
  const docs = await products
    .find({ status: "approved" })
    .sort({ isFeatured: -1, ratingAvg: -1, createdAt: -1 })
    .limit(6)
    .toArray();
  return docs.map((d) => serializeProduct(d));
}

export async function getTrendingProducts() {
  const products = getCollection(COLLECTIONS.PRODUCTS);
  const docs = await products
    .find({ status: "approved" })
    .sort({ totalSales: -1, ratingAvg: -1 })
    .limit(6)
    .toArray();
  return docs.map((d) => serializeProduct(d));
}

export async function getPublicProductByIdOrSlug(identifier, viewerUser = null) {
  const products = getCollection(COLLECTIONS.PRODUCTS);
  const query = ObjectId.isValid(String(identifier))
    ? { _id: new ObjectId(String(identifier)) }
    : { slug: String(identifier) };

  const doc = await products.findOne(query);
  if (!doc) throw new AppError("Product not found.", 404, "PRODUCT_NOT_FOUND");

  const isAdmin = viewerUser?.role === "admin";
  const isOwner = viewerUser?.id && String(viewerUser.id) === String(doc.sellerId);
  if (doc.status !== "approved" && !isAdmin && !isOwner) {
    throw new AppError("Product not found.", 404, "PRODUCT_NOT_FOUND");
  }

  let hasPurchased = false;
  if (viewerUser?.id) {
    const paidOrder = await getCollection(COLLECTIONS.ORDERS).findOne({
      buyerId: String(viewerUser.id),
      paymentStatus: "paid",
      "items.productId": String(doc._id),
    });
    hasPurchased = Boolean(paidOrder);
  }

  const sellerDoc = ObjectId.isValid(doc.sellerId)
    ? await getCollection(COLLECTIONS.USERS).findOne(
        { _id: new ObjectId(doc.sellerId) },
        { projection: { name: 1, image: 1, bio: 1, sellerProfile: 1 } }
      )
    : null;

  const related = await products
    .find({
      status: "approved",
      categoryId: doc.categoryId,
      _id: { $ne: doc._id },
    })
    .sort({ totalSales: -1 })
    .limit(3)
    .toArray();

  return {
    product: serializeProduct(doc, { includePrivate: isAdmin || isOwner }),
    hasPurchased,
    seller: sellerDoc
      ? {
          id: String(sellerDoc._id),
          name: sellerDoc.sellerProfile?.storeName || sellerDoc.name,
          ownerName: sellerDoc.name,
          image: sellerDoc.image || "",
          bio: sellerDoc.sellerProfile?.storeDescription || sellerDoc.bio || "",
          isVerified: sellerDoc.sellerProfile?.verificationStatus === "approved",
        }
      : {
          id: doc.sellerId,
          name: doc.sellerName,
          ownerName: doc.sellerName,
          image: "",
          bio: "",
          isVerified: Boolean(doc.sellerVerified),
        },
    relatedProducts: related.map((r) => serializeProduct(r)),
  };
}

export async function compareProductsByIds(idsParam) {
  const products = getCollection(COLLECTIONS.PRODUCTS);
  const rawIds = sanitizeStringArray(idsParam, { maxItems: 3, maxLen: 40 });
  const oids = rawIds.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
  if (oids.length === 0) return [];

  const docs = await products
    .find({ _id: { $in: oids }, status: "approved" })
    .toArray();
  return docs.map((d) => serializeProduct(d));
}

export async function createSellerProduct(sellerUser, body, uploadedFile) {
  if (!uploadedFile) {
    throw new AppError("Digital product file is required.", 400, "FILE_REQUIRED");
  }

  const title = String(body.title || "").trim();
  if (title.length < 3) {
    throw new AppError("Product name must be at least 3 characters.", 400, "INVALID_TITLE");
  }

  const categories = getCollection(COLLECTIONS.CATEGORIES);
  const catOid = parseObjectId(body.categoryId, "category");
  const category = await categories.findOne({ _id: catOid, isActive: true });
  if (!category) {
    throw new AppError("Please select a valid active category.", 400, "INVALID_CATEGORY");
  }

  const price = roundMoney(Number(body.price));
  if (!Number.isFinite(price) || price <= 0) {
    throw new AppError("Regular price must be greater than $0.", 400, "INVALID_PRICE");
  }

  let discountPrice = null;
  if (body.discountPrice !== undefined && body.discountPrice !== "" && body.discountPrice !== null) {
    const dp = roundMoney(Number(body.discountPrice));
    if (!Number.isFinite(dp) || dp <= 0 || dp >= price) {
      throw new AppError("Discount price must be greater than $0 and less than regular price.", 400, "INVALID_DISCOUNT");
    }
    discountPrice = dp;
  }

  const thumbnailUrl = String(body.thumbnailUrl || "").trim();
  if (!isValidHttpUrl(thumbnailUrl)) {
    throw new AppError("A valid thumbnail image URL is required.", 400, "INVALID_THUMBNAIL");
  }

  const previewImages = sanitizeStringArray(body.previewImages, { maxItems: 6, maxLen: 500 }).filter(isValidHttpUrl);
  const tags = sanitizeStringArray(body.tags, { maxItems: 12, maxLen: 32 });
  const software = sanitizeStringArray(body.software, { maxItems: 8, maxLen: 32 });

  const shortDescription = String(body.shortDescription || "").trim();
  const fullDescription = String(body.fullDescription || "").trim();
  if (shortDescription.length < 10 || fullDescription.length < 20) {
    throw new AppError("Please provide a clear short description (10+ chars) and full description (20+ chars).", 400, "INVALID_DESCRIPTION");
  }

  const slugBase = slugify(title) || "asset";
  const uniqueSlug = `${slugBase}-${crypto.randomBytes(3).toString("hex")}`;
  const now = new Date();
  const version = String(body.version || "1.0.0").trim().slice(0, 20) || "1.0.0";

  const doc = {
    title,
    slug: uniqueSlug,
    shortDescription,
    fullDescription,
    categoryId: String(category._id),
    categoryName: category.name,
    sellerId: String(sellerUser.id),
    sellerName: sellerUser.sellerProfile?.storeName || sellerUser.name,
    sellerVerified: sellerUser.sellerProfile?.verificationStatus === "approved",
    thumbnailUrl,
    previewImages: previewImages.length > 0 ? previewImages : [thumbnailUrl],
    price,
    discountPrice,
    effectivePrice: discountPrice ?? price,
    fileType: String(body.fileType || "ZIP").trim().toUpperCase(),
    fileSize: String(body.fileSize || formatFileSize(uploadedFile.size)).trim(),
    fileSizeBytes: uploadedFile.size || 0,
    storageKey: uploadedFile.filename,
    originalFileName: uploadedFile.originalname || uploadedFile.filename,
    tags,
    software,
    status: "pending", // Sellers can NEVER self-approve products
    rejectionReason: "",
    totalSales: 0,
    ratingAvg: 0,
    ratingCount: 0,
    isFeatured: false,
    version,
    updateHistory: [
      {
        version,
        note: "Initial release submitted for review.",
        updatedAt: now,
      },
    ],
    lastUpdatedAt: now,
    createdAt: now,
    updatedAt: now,
  };

  const res = await getCollection(COLLECTIONS.PRODUCTS).insertOne(doc);
  return serializeProduct({ ...doc, _id: res.insertedId }, { includePrivate: true });
}

export async function listSellerProducts(sellerId, query) {
  const products = getCollection(COLLECTIONS.PRODUCTS);
  const { page, limit, skip } = parsePagination(query, { defaultLimit: 10, maxLimit: 50 });

  const filter = { sellerId: String(sellerId) };
  if (query.status && query.status !== "all") {
    filter.status = String(query.status);
  }
  if (query.search) {
    filter.title = new RegExp(escapeRegex(String(query.search).trim()), "i");
  }

  const [items, total] = await Promise.all([
    products.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    products.countDocuments(filter),
  ]);

  return {
    items: items.map((d) => serializeProduct(d, { includePrivate: true })),
    meta: buildPaginationMeta({ total, page, limit }),
  };
}

export async function updateSellerProduct(sellerUser, productId, body, uploadedFile) {
  const products = getCollection(COLLECTIONS.PRODUCTS);
  const oid = parseObjectId(productId, "product ID");
  const existing = await products.findOne({ _id: oid });
  if (!existing) throw new AppError("Product not found.", 404, "PRODUCT_NOT_FOUND");

  if (String(existing.sellerId) !== String(sellerUser.id) && sellerUser.role !== "admin") {
    throw new AppError("You can only modify your own products.", 403, "FORBIDDEN");
  }

  const update = { updatedAt: new Date() };
  let requiresReapproval = false;

  if (body.title !== undefined && String(body.title).trim() !== existing.title) {
    update.title = String(body.title).trim();
    requiresReapproval = true;
  }
  if (body.shortDescription !== undefined) {
    update.shortDescription = String(body.shortDescription).trim();
    if (update.shortDescription !== existing.shortDescription) requiresReapproval = true;
  }
  if (body.fullDescription !== undefined) {
    update.fullDescription = String(body.fullDescription).trim();
    if (update.fullDescription !== existing.fullDescription) requiresReapproval = true;
  }
  if (body.categoryId !== undefined && body.categoryId !== existing.categoryId) {
    const catOid = parseObjectId(body.categoryId, "category");
    const cat = await getCollection(COLLECTIONS.CATEGORIES).findOne({ _id: catOid, isActive: true });
    if (!cat) throw new AppError("Invalid category.", 400, "INVALID_CATEGORY");
    update.categoryId = String(cat._id);
    update.categoryName = cat.name;
    requiresReapproval = true;
  }
  if (body.thumbnailUrl !== undefined && isValidHttpUrl(body.thumbnailUrl)) {
    update.thumbnailUrl = String(body.thumbnailUrl).trim();
  }
  if (body.previewImages !== undefined) {
    const imgs = sanitizeStringArray(body.previewImages, { maxItems: 6, maxLen: 500 }).filter(isValidHttpUrl);
    if (imgs.length > 0) update.previewImages = imgs;
  }
  if (body.price !== undefined) {
    const price = roundMoney(Number(body.price));
    if (!Number.isFinite(price) || price <= 0) throw new AppError("Invalid regular price.", 400, "INVALID_PRICE");
    update.price = price;
    if (price !== existing.price) requiresReapproval = true;
  }
  if (body.discountPrice !== undefined) {
    if (body.discountPrice === "" || body.discountPrice === null || body.discountPrice === "null") {
      update.discountPrice = null;
    } else {
      const dp = roundMoney(Number(body.discountPrice));
      const basePrice = update.price ?? existing.price;
      if (!Number.isFinite(dp) || dp <= 0 || dp >= basePrice) {
        throw new AppError("Discount price must be less than regular price.", 400, "INVALID_DISCOUNT");
      }
      update.discountPrice = dp;
    }
    requiresReapproval = true;
  }
  const finalPrice = update.price ?? existing.price;
  const finalDiscount = update.discountPrice !== undefined ? update.discountPrice : existing.discountPrice;
  update.effectivePrice = finalDiscount !== null && finalDiscount !== undefined && finalDiscount < finalPrice
    ? finalDiscount
    : finalPrice;

  if (body.tags !== undefined) update.tags = sanitizeStringArray(body.tags, { maxItems: 12, maxLen: 32 });
  if (body.software !== undefined) update.software = sanitizeStringArray(body.software, { maxItems: 8, maxLen: 32 });
  if (body.fileType !== undefined && String(body.fileType).trim()) {
    update.fileType = String(body.fileType).trim().toUpperCase();
  }
  if (body.fileSize !== undefined && String(body.fileSize).trim()) {
    update.fileSize = String(body.fileSize).trim();
  }

  let pushHistory = null;
  if (uploadedFile) {
    update.storageKey = uploadedFile.filename;
    update.originalFileName = uploadedFile.originalname || uploadedFile.filename;
    update.fileSizeBytes = uploadedFile.size || 0;
    if (!body.fileSize) update.fileSize = formatFileSize(uploadedFile.size);
    requiresReapproval = true;
  }

  // Optional 5: Product Update Notifications
  const nextVersion = body.version ? String(body.version).trim().slice(0, 20) : "";
  const updateNote = body.updateNote ? String(body.updateNote).trim().slice(0, 240) : "";
  if ((nextVersion && nextVersion !== existing.version) || updateNote) {
    const versionToSave = nextVersion || existing.version || "1.0.1";
    update.version = versionToSave;
    update.lastUpdatedAt = new Date();
    pushHistory = {
      version: versionToSave,
      note: updateNote || `Updated package to v${versionToSave}.`,
      updatedAt: new Date(),
    };
  }

  // Sellers cannot approve their own products; meaningful edits return to pending for re-approval
  if (sellerUser.role !== "admin" && (requiresReapproval || existing.status === "rejected")) {
    update.status = "pending";
    update.rejectionReason = "";
  }

  const ops = { $set: update };
  if (pushHistory) ops.$push = { updateHistory: pushHistory };

  const updated = await products.findOneAndUpdate({ _id: oid }, ops, { returnDocument: "after" });
  return serializeProduct(updated, { includePrivate: true });
}

export async function archiveOrDeleteSellerProduct(sellerUser, productId, mode = "archive") {
  const products = getCollection(COLLECTIONS.PRODUCTS);
  const oid = parseObjectId(productId, "product ID");
  const existing = await products.findOne({ _id: oid });
  if (!existing) throw new AppError("Product not found.", 404, "PRODUCT_NOT_FOUND");

  if (String(existing.sellerId) !== String(sellerUser.id) && sellerUser.role !== "admin") {
    throw new AppError("You can only remove your own products.", 403, "FORBIDDEN");
  }

  // Preserve order history integrity: archive if product already has sales, unless Admin forces delete
  if (mode === "delete" && (sellerUser.role === "admin" || (existing.totalSales || 0) === 0)) {
    await products.deleteOne({ _id: oid });
    return { id: String(oid), action: "deleted" };
  }

  await products.updateOne(
    { _id: oid },
    { $set: { status: "archived", updatedAt: new Date() } }
  );
  return { id: String(oid), action: "archived" };
}

export async function listAdminProducts(query) {
  const products = getCollection(COLLECTIONS.PRODUCTS);
  const { page, limit, skip } = parsePagination(query, { defaultLimit: 12, maxLimit: 50 });

  const filter = {};
  if (query.status && query.status !== "all") {
    filter.status = String(query.status);
  }
  if (query.search) {
    const rx = new RegExp(escapeRegex(String(query.search).trim()), "i");
    filter.$or = [{ title: rx }, { sellerName: rx }, { categoryName: rx }];
  }

  const [items, total] = await Promise.all([
    products.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    products.countDocuments(filter),
  ]);

  return {
    items: items.map((d) => serializeProduct(d, { includePrivate: true })),
    meta: buildPaginationMeta({ total, page, limit }),
  };
}

export async function moderateAdminProduct(productId, { status, rejectionReason = "", isFeatured }) {
  const products = getCollection(COLLECTIONS.PRODUCTS);
  const oid = parseObjectId(productId, "product ID");

  const allowed = ["approved", "rejected", "archived", "pending"];
  if (!allowed.includes(status)) {
    throw new AppError("Invalid product status.", 400, "INVALID_STATUS");
  }
  if (status === "rejected" && String(rejectionReason || "").trim().length < 5) {
    throw new AppError("A clear rejection reason (minimum 5 characters) is required.", 400, "REJECTION_REASON_REQUIRED");
  }

  const update = {
    status,
    rejectionReason: status === "rejected" ? String(rejectionReason).trim() : "",
    updatedAt: new Date(),
  };
  if (isFeatured !== undefined) update.isFeatured = Boolean(isFeatured);

  const updated = await products.findOneAndUpdate(
    { _id: oid },
    { $set: update },
    { returnDocument: "after" }
  );
  if (!updated) throw new AppError("Product not found.", 404, "PRODUCT_NOT_FOUND");
  return serializeProduct(updated, { includePrivate: true });
}

export async function authorizeAndLocateDownload(user, productId) {
  const products = getCollection(COLLECTIONS.PRODUCTS);
  const orders = getCollection(COLLECTIONS.ORDERS);
  const oid = parseObjectId(productId, "product ID");
  const product = await products.findOne({ _id: oid });
  if (!product) throw new AppError("Product not found.", 404, "PRODUCT_NOT_FOUND");

  const isAdmin = user.role === "admin";
  const isSellerOwner = user.role === "seller" && String(product.sellerId) === String(user.id);

  let paidOrder = null;
  if (!isAdmin && !isSellerOwner) {
    paidOrder = await orders.findOne({
      buyerId: String(user.id),
      paymentStatus: "paid",
      "items.productId": String(product._id),
    });
    if (!paidOrder) {
      throw new AppError("Purchase required to download this digital asset.", 403, "DOWNLOAD_FORBIDDEN");
    }
  }

  const filePath = resolvePrivateFilePath(product.storageKey);
  const downloadName = product.originalFileName || `${product.slug}.${(product.fileType || "zip").toLowerCase()}`;

  if (paidOrder) {
    await orders.updateOne(
      { _id: paidOrder._id, "items.productId": String(product._id) },
      {
        $set: { "items.$.lastDownloadedAt": new Date() },
        $inc: { "items.$.downloadCount": 1 },
      }
    );
  }

  if (fs.existsSync(filePath)) {
    return { filePath, downloadName, buffer: null };
  }

  // Serverless deployments (Vercel) do not persist gitignored seed files across invocations.
  // For seeded demo items, return the verified package manifest only AFTER passing auth + ownership checks.
  if (String(product.storageKey || "").startsWith("seed-")) {
    const content = [
      "PixelMart Digital Asset Package",
      "================================",
      `Product: ${product.title}`,
      `Format:  ${product.fileType || "ZIP"}`,
      `Version: v${product.version || "1.0.0"}`,
      `Creator: ${product.sellerName || "PixelMart Creator"}`,
      "",
      "Authorized download verified by PixelMart server.",
      `Downloaded at: ${new Date().toISOString()}`,
    ].join("\n");
    return { filePath: null, downloadName, buffer: Buffer.from(content, "utf8") };
  }

  throw new AppError("File asset is currently unavailable in private storage.", 404, "FILE_MISSING");
}
