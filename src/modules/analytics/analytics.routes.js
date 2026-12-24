import { Router } from "express";
import { verifyAdmin, verifyBuyer, verifySeller, verifyToken } from "../../middlewares/auth.middleware.js";
import { sendSuccess } from "../../utils/response.js";
import { getAdminOverview, getBuyerOverview, getSellerOverview } from "./analytics.service.js";

const router = Router();

router.get("/buyer/overview", verifyToken, verifyBuyer, async (req, res) => {
  const data = await getBuyerOverview(req.user.id);
  return sendSuccess(res, data, "Buyer overview retrieved");
});

router.get("/seller/overview", verifyToken, verifySeller, async (req, res) => {
  const data = await getSellerOverview(req.user.id);
  return sendSuccess(res, data, "Seller overview retrieved");
});

router.get("/admin/overview", verifyToken, verifyAdmin, async (_req, res) => {
  const data = await getAdminOverview();
  return sendSuccess(res, data, "Admin overview retrieved");
});

export default router;
