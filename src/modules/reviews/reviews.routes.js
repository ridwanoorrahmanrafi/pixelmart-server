import { Router } from "express";
import { verifyAdmin, verifyBuyer, verifySeller, verifyToken } from "../../middlewares/auth.middleware.js";
import { sendSuccess } from "../../utils/response.js";
import {
  createBuyerReview,
  deleteBuyerReview,
  listAdminReviews,
  listBuyerReviewableProducts,
  listBuyerReviews,
  listFeaturedReviews,
  listReviewsByProduct,
  listSellerReviews,
  removeAdminReview,
  updateBuyerReview,
} from "./reviews.service.js";

const router = Router();

// Public
router.get("/featured", async (req, res) => {
  const limit = Number(req.query.limit) || 4;
  const data = await listFeaturedReviews(limit);
  return sendSuccess(res, data, "Featured reviews retrieved");
});

router.get("/product/:productId", async (req, res) => {
  const data = await listReviewsByProduct(req.params.productId);
  return sendSuccess(res, data, "Product reviews retrieved");
});

// Buyer CRUD (verified purchasers only)
router.get("/buyer/me", verifyToken, verifyBuyer, async (req, res) => {
  const [reviews, eligible] = await Promise.all([
    listBuyerReviews(req.user.id),
    listBuyerReviewableProducts(req.user.id),
  ]);
  return sendSuccess(res, { reviews, eligibleProducts: eligible }, "Buyer reviews retrieved");
});

router.post("/", verifyToken, verifyBuyer, async (req, res) => {
  const data = await createBuyerReview(req.user, req.body || {});
  return sendSuccess(res, data, "Review submitted", 201);
});

router.patch("/:id", verifyToken, verifyBuyer, async (req, res) => {
  const data = await updateBuyerReview(req.user.id, req.params.id, req.body || {});
  return sendSuccess(res, data, "Review updated");
});

router.delete("/:id", verifyToken, verifyBuyer, async (req, res) => {
  const data = await deleteBuyerReview(req.user.id, req.params.id);
  return sendSuccess(res, data, "Review deleted");
});

// Seller read-only reviews for their own products
router.get("/seller/me", verifyToken, verifySeller, async (req, res) => {
  const result = await listSellerReviews(req.user.id, req.query);
  return sendSuccess(res, result.items, "Seller product reviews retrieved", 200, result.meta);
});

// Admin moderation
router.get("/admin/all", verifyToken, verifyAdmin, async (req, res) => {
  const result = await listAdminReviews(req.query);
  return sendSuccess(res, result.items, "All reviews retrieved", 200, result.meta);
});

router.delete("/admin/:id", verifyToken, verifyAdmin, async (req, res) => {
  const reason = req.body?.moderationReason || req.query?.moderationReason || "";
  const data = await removeAdminReview(req.params.id, reason);
  return sendSuccess(res, data, "Review removed by moderation");
});

export default router;
