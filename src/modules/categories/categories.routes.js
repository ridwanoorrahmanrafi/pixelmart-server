import { Router } from "express";
import { verifyAdmin, verifyToken } from "../../middlewares/auth.middleware.js";
import { sendSuccess } from "../../utils/response.js";
import {
  createCategory,
  deleteCategory,
  listActiveCategories,
  listAllCategoriesAdmin,
  updateCategory,
} from "./categories.service.js";

const router = Router();

router.get("/", async (_req, res) => {
  const data = await listActiveCategories();
  return sendSuccess(res, data, "Categories retrieved");
});

router.get("/admin/all", verifyToken, verifyAdmin, async (_req, res) => {
  const data = await listAllCategoriesAdmin();
  return sendSuccess(res, data, "Admin categories retrieved");
});

router.post("/", verifyToken, verifyAdmin, async (req, res) => {
  const data = await createCategory(req.body || {});
  return sendSuccess(res, data, "Category created", 201);
});

router.patch("/:id", verifyToken, verifyAdmin, async (req, res) => {
  const data = await updateCategory(req.params.id, req.body || {});
  return sendSuccess(res, data, "Category updated");
});

router.delete("/:id", verifyToken, verifyAdmin, async (req, res) => {
  const data = await deleteCategory(req.params.id);
  return sendSuccess(res, data, "Category deleted");
});

export default router;
