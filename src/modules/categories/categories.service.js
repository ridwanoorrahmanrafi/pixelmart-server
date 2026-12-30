import { COLLECTIONS, getCollection } from "../../config/db.js";
import { AppError, slugify } from "../../utils/response.js";
import { parseObjectId } from "../../utils/validate.js";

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
          as: "counts",
        },
      },
      {
        $addFields: {
          productCount: { $ifNull: [{ $arrayElemAt: ["$counts.count", 0] }, 0] },
        },
      },
      { $project: { counts: 0 } },
    ])
    .toArray();

  return rows.map((c) => ({
    id: String(c._id),
    name: c.name,
    slug: c.slug,
    description: c.description || "",
    icon: c.icon || "Layers",
    order: c.order || 0,
    isActive: Boolean(c.isActive),
    productCount: c.productCount || 0,
  }));
}

export async function listAllCategoriesAdmin() {
  const rows = await getCollection(COLLECTIONS.CATEGORIES).find({}).sort({ order: 1, name: 1 }).toArray();
  return rows.map((c) => ({
    id: String(c._id),
    name: c.name,
    slug: c.slug,
    description: c.description || "",
    icon: c.icon || "Layers",
    order: c.order || 0,
    isActive: Boolean(c.isActive),
    createdAt: c.createdAt || null,
  }));
}

export async function createCategory(payload) {
  const name = String(payload.name || "").trim();
  if (name.length < 2) throw new AppError("Category name must be at least 2 characters.", 400, "INVALID_NAME");
  const slug = slugify(payload.slug || name);
  if (!slug) throw new AppError("Invalid category slug.", 400, "INVALID_SLUG");

  const now = new Date();
  const doc = {
    name,
    slug,
    description: String(payload.description || "").trim().slice(0, 240),
    icon: String(payload.icon || "Layers").trim().slice(0, 32),
    order: Number.isFinite(Number(payload.order)) ? Number(payload.order) : 99,
    isActive: payload.isActive !== undefined ? Boolean(payload.isActive) : true,
    createdAt: now,
    updatedAt: now,
  };
  const res = await getCollection(COLLECTIONS.CATEGORIES).insertOne(doc);
  return { id: String(res.insertedId), ...doc };
}

export async function updateCategory(categoryId, payload) {
  const oid = parseObjectId(categoryId, "category ID");
  const update = { updatedAt: new Date() };
  if (payload.name !== undefined) {
    const name = String(payload.name).trim();
    if (name.length < 2) throw new AppError("Category name must be at least 2 characters.", 400, "INVALID_NAME");
    update.name = name;
  }
  if (payload.slug !== undefined) update.slug = slugify(payload.slug);
  if (payload.description !== undefined) update.description = String(payload.description).trim().slice(0, 240);
  if (payload.icon !== undefined) update.icon = String(payload.icon).trim().slice(0, 32);
  if (payload.order !== undefined && Number.isFinite(Number(payload.order))) update.order = Number(payload.order);
  if (payload.isActive !== undefined) update.isActive = Boolean(payload.isActive);

  const updated = await getCollection(COLLECTIONS.CATEGORIES).findOneAndUpdate(
    { _id: oid },
    { $set: update },
    { returnDocument: "after" }
  );
  if (!updated) throw new AppError("Category not found.", 404, "CATEGORY_NOT_FOUND");
  if (update.name) {
    await getCollection(COLLECTIONS.PRODUCTS).updateMany({ categoryId: String(oid) }, { $set: { categoryName: update.name } });
  }
  return {
    id: String(updated._id),
    name: updated.name,
    slug: updated.slug,
    description: updated.description || "",
    icon: updated.icon || "Layers",
    order: updated.order || 0,
    isActive: Boolean(updated.isActive),
  };
}

export async function deleteCategory(categoryId) {
  const oid = parseObjectId(categoryId, "category ID");
  const usedCount = await getCollection(COLLECTIONS.PRODUCTS).countDocuments({ categoryId: String(oid) });
  if (usedCount > 0) {
    throw new AppError(
      `Cannot delete category with ${usedCount} existing product(s). Disable it instead.`,
      400,
      "CATEGORY_IN_USE"
    );
  }
  const res = await getCollection(COLLECTIONS.CATEGORIES).deleteOne({ _id: oid });
  if (res.deletedCount === 0) throw new AppError("Category not found.", 404, "CATEGORY_NOT_FOUND");
  return { id: String(oid), deleted: true };
}
