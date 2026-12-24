import { Router } from "express";
import { verifyAdmin, verifyBuyer, verifyToken } from "../../middlewares/auth.middleware.js";
import { sendSuccess } from "../../utils/response.js";
import {
  createCoupon,
  deleteCoupon,
  listCoupons,
  toggleCouponStatus,
  validateCouponForBuyer,
} from "./coupons.service.js";

const router = Router();

router.post("/validate", verifyToken, verifyBuyer, async (req, res) => {
  const data = await validateCouponForBuyer({
    code: req.body?.code,
    orderAmount: Number(req.body?.orderAmount) || 0,
    buyerId: req.user.id,
  });
  return sendSuccess(res, data, "Coupon applied");
});

router.get("/admin/all", verifyToken, verifyAdmin, async (_req, res) => {
  const data = await listCoupons();
  return sendSuccess(res, data, "Coupons retrieved");
});

router.post("/admin", verifyToken, verifyAdmin, async (req, res) => {
  const data = await createCoupon(req.user.id, req.body || {});
  return sendSuccess(res, data, "Coupon created", 201);
});

router.patch("/admin/:code", verifyToken, verifyAdmin, async (req, res) => {
  const data = await toggleCouponStatus(req.params.code, req.body?.isActive);
  return sendSuccess(res, data, "Coupon updated");
});

router.delete("/admin/:code", verifyToken, verifyAdmin, async (req, res) => {
  const data = await deleteCoupon(req.params.code);
  return sendSuccess(res, data, "Coupon deleted");
});

export default router;
