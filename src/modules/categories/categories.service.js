import { COLLECTIONS, getCollection } from "../../config/db.js";
import { AppError, slugify } from "../../utils/response.js";
import { parseObjectId } from "../../utils/validate.js";

function serializeCategory(doc) {
  return {
    id: String(doc._id),
    name: doc.name,
    slug: doc.slug,
    description: doc.description || "",
    icon: doc.icon || "Layers",
    isActive: Boolean(doc.isActive),
    order: doc.order ?? 0,
    productCount: doc.productCount ?? 0,
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

export async function listActiveCategories() {
  const categories = getCollection(COLLECTIONS.CATEGORIES);
  const rows = await categories
    .aggregate([
      { $match: { isActive: true } },
      { $sort: { order: 1, name: 1 } },
      {
        $lookup: {
          from: COLLECTIONS.PRODUCTS,
          let: { catId: { $toString: "$_id" } },
          pipeline: [
            { $match: { $expr: { $and: [{ $eq: ["$categoryId", "$$catId"] }, { $eq: ["$status", "approved"] }] } } },
            { $count: "count" },
          ],
          as: "stats",
        },
      },
      {
        $addFields: {
          productCount: { $ifNull: [{ $arrayElemAt: ["$stats.count", 0] }, 0] },
        },
      },
      { $project: { stats: 0 } },
    ])
    .toArray();

  return rows.map(serializeCategory);
}

export async function listAllCategories() {
  const categories = getCollection(COLLECTIONS.CATEGORIES);
  const rows = await categories.find({}).sort({ order: 1, name: 1 }).toArray();
  return rows.map(serializeCategory);
}

export async function createCategory({ name, description = "", icon = "Layers", order = 0, isActive = true }) {
  const categories = getCollection(COLLECTIONS.CATEGORIES);
  const slug = slugify(name);
  if (!slug) throw new AppError("Category name is invalid.", 400, "INVALID_CATEGORY");

  const existing = await categories.findOne({ slug });
  if (existing) throw new AppError("A category with this name already exists.", 409, "DUPLICATE_CATEGORY");

  const now = new Date();
  const doc = {
    name: String(name).trim(),
    slug,
    description: String(description).trim(),
    icon: String(icon).trim() || "Layers",
    order: Number(order) || 0,
    isActive: Boolean(isActive),
    createdAt: now,
    updatedAt: now,
  };
  const res = await categories.insertOne(doc);
  return serializeCategory({ ...doc, _id: res.insertedId });
}

export async function updateCategory(id, payload) {
  const categories = getCollection(COLLECTIONS.CATEGORIES);
  const oid = parseObjectId(id, "category ID");
  const update = { updatedAt: new Date() };

  if (payload.name !== undefined) {
    update.name = String(payload.name).trim();
    update.slug = slugify(update.name);
  }
  if (payload.description !== undefined) update.description = String(payload.description).trim();
  if (payload.icon !== undefined) update.icon = String(payload.icon).trim() || "Layers";
  if (payload.order !== undefined) update.order = Number(payload.order) || 0;
  if (payload.isActive !== undefined) update.isActive = Boolean(payload.isActive);

  const updated = await categories.findOneAndUpdate(
    { _id: oid },
    { $set: update },
    { returnDocument: "after" }
  );
  if (!updated) throw new AppError("Category not found.", 404, "CATEGORY_NOT_FOUND");
  return serializeCategory(updated);
}
