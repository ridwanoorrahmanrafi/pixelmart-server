import { Router } from "express";
import { verifyAdmin, verifyToken } from "../../middlewares/auth.middleware.js";
import { sendSuccess } from "../../utils/response.js";
import { createAdminCoupon, listAdminCoupons, toggleOrDeleteAdminCoupon } from "./coupons.service.js";

const router = Router();

router.get("/admin", verifyToken, verifyAdmin, async (_req, res) => {
  const data = await listAdminCoupons();
  return sendSuccess(res, data, "Coupons retrieved");
});

router.post("/admin", verifyToken, verifyAdmin, async (req, res) => {
  const data = await createAdminCoupon(req.body || {});
  return sendSuccess(res, data, "Coupon created", 201);
});

router.patch("/admin/:code", verifyToken, verifyAdmin, async (req, res) => {
  const data = await toggleOrDeleteAdminCoupon(req.params.code, { isActive: req.body?.isActive });
  return sendSuccess(res, data, "Coupon updated");
});

router.delete("/admin/:code", verifyToken, verifyAdmin, async (req, res) => {
  const data = await toggleOrDeleteAdminCoupon(req.params.code, { remove: true });
  return sendSuccess(res, data, "Coupon deleted");
});

export default router;
