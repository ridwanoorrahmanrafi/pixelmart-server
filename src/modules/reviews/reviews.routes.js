import { Router } from "express";
import { verifyAdmin, verifyBuyer, verifySeller, verifyToken } from "../../middlewares/auth.middleware.js";
import { sendSuccess } from "../../utils/response.js";
import {
  createReview,
  deleteReviewByAdmin,
  deleteReviewByOwner,
  listAdminReviews,
  listBuyerReviews,
  listFeaturedReviews,
  listProductReviews,
  listSellerReviews,
  updateReview,
} from "./reviews.service.js";

const router = Router();

router.get("/featured", async (req, res) => {
  const data = await listFeaturedReviews(Number(req.query.limit) || 6);
  return sendSuccess(res, data, "Featured reviews retrieved");
});

router.get("/product/:productId", async (req, res) => {
  const data = await listProductReviews(req.params.productId);
  return sendSuccess(res, data, "Product reviews retrieved");
});

router.get("/buyer/mine", verifyToken, verifyBuyer, async (req, res) => {
  const data = await listBuyerReviews(req.user.id);
  return sendSuccess(res, data, "Buyer reviews retrieved");
});

router.post("/", verifyToken, verifyBuyer, async (req, res) => {
  const data = await createReview(req.user, req.body || {});
  return sendSuccess(res, data, "Review submitted", 201);
});

router.patch("/:id", verifyToken, verifyBuyer, async (req, res) => {
  const data = await updateReview(req.user, req.params.id, req.body || {});
  return sendSuccess(res, data, "Review updated");
});

router.delete("/:id", verifyToken, verifyBuyer, async (req, res) => {
  const data = await deleteReviewByOwner(req.user, req.params.id);
  return sendSuccess(res, data, "Review deleted");
});

router.get("/seller/mine", verifyToken, verifySeller, async (req, res) => {
  const data = await listSellerReviews(req.user.id, req.query);
  return sendSuccess(res, data, "Seller reviews retrieved");
});

router.get("/admin/all", verifyToken, verifyAdmin, async (req, res) => {
  const result = await listAdminReviews(req.query);
  return sendSuccess(res, result.items, "Admin reviews retrieved", 200, result.meta);
});

router.delete("/admin/:id", verifyToken, verifyAdmin, async (req, res) => {
  const data = await deleteReviewByAdmin(req.params.id, req.body?.reason);
  return sendSuccess(res, data, "Review removed");
});

export default router;
