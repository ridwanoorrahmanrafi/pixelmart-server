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

// Sync / register authenticated Firebase user into MongoDB `users` (strictly defaults to buyer role)
router.post("/sync", verifyFirebaseTokenOnly, async (req, res) => {
  const data = await syncFirebaseUser(req.firebaseUser, req.body || {});
  return sendSuccess(res, data, "User synced");
});

// Public creator endpoints
router.get("/creators/featured", async (req, res) => {
  const limit = Number(req.query.limit) || 6;
  const data = await listFeaturedCreators(limit);
  return sendSuccess(res, data, "Featured creators retrieved");
});

router.get("/creators/:id", async (req, res) => {
  const data = await getPublicSellerProfile(req.params.id);
  return sendSuccess(res, data, "Creator profile retrieved");
});

// Current authenticated user
router.get("/me", verifyToken, async (req, res) => {
  const data = await getUserById(req.user.id);
  return sendSuccess(res, data, "Profile retrieved");
});

router.patch("/me", verifyToken, async (req, res) => {
  const data = await updateOwnProfile(req.user.id, req.body);
  return sendSuccess(res, data, "Profile updated");
});

// Optional 1: Wishlist
router.get("/me/wishlist", verifyToken, async (req, res) => {
  const data = await getWishlistProducts(req.user.id);
  return sendSuccess(res, data, "Wishlist retrieved");
});

router.post("/me/wishlist/:productId", verifyToken, async (req, res) => {
  const data = await toggleWishlistProduct(req.user.id, req.params.productId);
  return sendSuccess(res, data, data.wishlisted ? "Added to wishlist" : "Removed from wishlist");
});

// Become a Seller application (buyers only)
router.post("/seller-application", verifyToken, async (req, res) => {
  const data = await submitSellerApplication(req.user, req.body);
  return sendSuccess(res, data, "Seller application submitted", 201);
});

// Optional 4: Seller Verification request
router.post("/seller-verification", verifyToken, verifySeller, async (req, res) => {
  const data = await submitSellerVerification(req.user, req.body);
  return sendSuccess(res, data, "Verification request submitted", 201);
});

// Admin user & seller application management
router.get("/admin/users", verifyToken, verifyAdmin, async (req, res) => {
  const result = await listAdminUsers(req.query);
  return sendSuccess(res, result.items, "Users retrieved", 200, result.meta);
});

router.patch("/admin/users/:id/role", verifyToken, verifyAdmin, async (req, res) => {
  const data = await updateAdminUserRole(req.params.id, req.body?.role);
  return sendSuccess(res, data, "User role updated");
});

router.patch("/admin/users/:id/status", verifyToken, verifyAdmin, async (req, res) => {
  const data = await updateAdminUserStatus(req.params.id, req.body?.status);
  return sendSuccess(res, data, `User account marked as ${data.status}`);
});

router.get("/admin/seller-applications", verifyToken, verifyAdmin, async (req, res) => {
  const data = await listSellerApplications(req.query);
  return sendSuccess(res, data, "Seller applications retrieved");
});

router.patch("/admin/seller-applications/:id", verifyToken, verifyAdmin, async (req, res) => {
  const data = await reviewSellerApplication(req.params.id, req.body || {});
  return sendSuccess(res, data, "Seller application reviewed");
});

router.patch("/admin/seller-verification/:id", verifyToken, verifyAdmin, async (req, res) => {
  const data = await reviewSellerVerification(req.params.id, req.body || {});
  return sendSuccess(res, data, "Seller verification updated");
});

export default router;
