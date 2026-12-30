import { Router } from "express";
import { verifyAdmin, verifyFirebaseTokenOnly, verifySeller, verifyToken } from "../../middlewares/auth.middleware.js";
import { sendSuccess } from "../../utils/response.js";
import {
  getPublicSellerProfile,
  getUserById,
  getWishlistProducts,
  listAdminUsers,
  listFeaturedCreators,
  listSellerApplications,
  reviewSellerApplication,
  reviewSellerVerification,
  submitSellerApplication,
  submitSellerVerification,
  syncFirebaseUser,
  toggleWishlistProduct,
  updateAdminUserRole,
  updateAdminUserStatus,
  updateOwnProfile,
} from "./users.service.js";

const router = Router();

router.post("/sync", verifyFirebaseTokenOnly, async (req, res) => {
  const data = await syncFirebaseUser(req.firebaseUser, req.body || {});
  return sendSuccess(res, data, "User synced");
});

router.get("/creators/featured", async (req, res) => {
  const limit = Number(req.query.limit) || 6;
  const data = await listFeaturedCreators(limit);
  return sendSuccess(res, data, "Featured creators retrieved");
});

router.get("/creators/:id", async (req, res) => {
  const data = await getPublicSellerProfile(req.params.id);
  return sendSuccess(res, data, "Creator profile retrieved");
});

router.get("/me", verifyToken, async (req, res) => {
  const data = await getUserById(req.user.id);
  return sendSuccess(res, data, "Profile retrieved");
});

router.patch("/me", verifyToken, async (req, res) => {
  const data = await updateOwnProfile(req.user.id, req.body || {});
  return sendSuccess(res, data, "Profile updated");
});

router.get("/me/wishlist", verifyToken, async (req, res) => {
  const data = await getWishlistProducts(req.user.id);
  return sendSuccess(res, data, "Wishlist retrieved");
});

router.post("/me/wishlist/:productId", verifyToken, async (req, res) => {
  const data = await toggleWishlistProduct(req.user.id, req.params.productId);
  return sendSuccess(res, data, data.wishlisted ? "Added to wishlist" : "Removed from wishlist");
});

router.post("/seller-application", verifyToken, async (req, res) => {
  const data = await submitSellerApplication(req.user, req.body || {});
  return sendSuccess(res, data, "Seller application submitted", 201);
});

router.post("/seller-verification", verifyToken, verifySeller, async (req, res) => {
  const data = await submitSellerVerification(req.user, req.body || {});
  return sendSuccess(res, data, "Verification request submitted", 201);
});

router.get("/admin/all", verifyToken, verifyAdmin, async (req, res) => {
  const result = await listAdminUsers(req.query);
  return sendSuccess(res, result.items, "Users retrieved", 200, result.meta);
});

router.patch("/admin/:id/role", verifyToken, verifyAdmin, async (req, res) => {
  const data = await updateAdminUserRole(req.params.id, req.body?.role);
  return sendSuccess(res, data, "User role updated");
});

router.patch("/admin/:id/status", verifyToken, verifyAdmin, async (req, res) => {
  const data = await updateAdminUserStatus(req.params.id, req.body?.status);
  return sendSuccess(res, data, "User status updated");
});

router.get("/admin/seller-applications", verifyToken, verifyAdmin, async (req, res) => {
  const data = await listSellerApplications(req.query);
  return sendSuccess(res, data, "Seller applications retrieved");
});

router.patch("/admin/seller-applications/:id", verifyToken, verifyAdmin, async (req, res) => {
  const data = await reviewSellerApplication(req.params.id, req.body || {});
  return sendSuccess(res, data, "Seller application reviewed");
});

router.patch("/admin/seller-verifications/:id", verifyToken, verifyAdmin, async (req, res) => {
  const data = await reviewSellerVerification(req.params.id, req.body || {});
  return sendSuccess(res, data, "Seller verification updated");
});

export default router;
