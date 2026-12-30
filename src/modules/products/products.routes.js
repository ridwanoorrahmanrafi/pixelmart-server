import { Router } from "express";
import { optionalAuth, verifyAdmin, verifySeller, verifyToken } from "../../middlewares/auth.middleware.js";
import { uploadDigitalProductFile } from "../../middlewares/upload.middleware.js";
import { sendSuccess } from "../../utils/response.js";
import {
  archiveOrDeleteSellerProduct,
  authorizeAndLocateDownload,
  compareProductsByIds,
  createSellerProduct,
  getHomeCollections,
  getPublicProductByIdOrSlug,
  listAdminProducts,
  listPublicProducts,
  listSellerProducts,
  moderateAdminProduct,
  updateSellerProduct,
} from "./products.service.js";

const router = Router();

router.get("/home", async (_req, res) => {
  const data = await getHomeCollections();
  return sendSuccess(res, data, "Home product collections retrieved");
});

router.get("/compare", async (req, res) => {
  const data = await compareProductsByIds(req.query.ids || "");
  return sendSuccess(res, data, "Comparison products retrieved");
});

router.get("/", async (req, res) => {
  const result = await listPublicProducts(req.query);
  return sendSuccess(res, result.items, "Products retrieved", 200, {
    ...result.meta,
    availableFileTypes: result.availableFileTypes,
  });
});

router.get("/seller/mine", verifyToken, verifySeller, async (req, res) => {
  const result = await listSellerProducts(req.user.id, req.query);
  return sendSuccess(res, result.items, "Seller products retrieved", 200, result.meta);
});

router.post(
  "/seller",
  verifyToken,
  verifySeller,
  uploadDigitalProductFile.single("productFile"),
  async (req, res) => {
    const data = await createSellerProduct(req.user, req.body || {}, req.file);
    return sendSuccess(res, data, "Product submitted for review", 201);
  }
);

router.patch(
  "/seller/:id",
  verifyToken,
  verifySeller,
  uploadDigitalProductFile.single("productFile"),
  async (req, res) => {
    const data = await updateSellerProduct(req.user, req.params.id, req.body || {}, req.file);
    return sendSuccess(res, data, "Product updated");
  }
);

router.delete("/seller/:id", verifyToken, verifySeller, async (req, res) => {
  const mode = req.query.mode === "delete" ? "delete" : "archive";
  const data = await archiveOrDeleteSellerProduct(req.user, req.params.id, mode);
  return sendSuccess(res, data, `Product ${data.action}`);
});

router.get("/admin/all", verifyToken, verifyAdmin, async (req, res) => {
  const result = await listAdminProducts(req.query);
  return sendSuccess(res, result.items, "Admin products retrieved", 200, result.meta);
});

router.patch("/admin/:id/moderate", verifyToken, verifyAdmin, async (req, res) => {
  const data = await moderateAdminProduct(req.params.id, req.body || {});
  return sendSuccess(res, data, "Product moderation updated");
});

router.delete("/admin/:id", verifyToken, verifyAdmin, async (req, res) => {
  const data = await archiveOrDeleteSellerProduct(req.user, req.params.id, "delete");
  return sendSuccess(res, data, "Product deleted");
});

router.get("/:id/download", verifyToken, async (req, res) => {
  const { filePath, downloadName, buffer } = await authorizeAndLocateDownload(req.user, req.params.id);
  if (buffer) {
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${downloadName.replace(/"/g, "")}"`);
    return res.send(buffer);
  }
  return res.download(filePath, downloadName);
});

router.get("/:identifier", optionalAuth, async (req, res) => {
  const data = await getPublicProductByIdOrSlug(req.params.identifier, req.user);
  return sendSuccess(res, data, "Product details retrieved");
});

export default router;
