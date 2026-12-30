import { Router } from "express";
import { verifyAdmin, verifyBuyer, verifySeller, verifyToken } from "../../middlewares/auth.middleware.js";
import { sendSuccess } from "../../utils/response.js";
import { initiateStripeCheckoutSession } from "../payments/payments.service.js";
import { buildOrderSummary, createPendingOrder, listAdminOrders, listBuyerOrders, listSellerSales } from "./orders.service.js";

const router = Router();

router.post("/summary", verifyToken, verifyBuyer, async (req, res) => {
  const data = await buildOrderSummary({
    buyerId: req.user.id,
    productIds: req.body?.productIds,
    couponCode: req.body?.couponCode,
  });
  return sendSuccess(res, data, "Order summary calculated");
});

router.post("/checkout", verifyToken, verifyBuyer, async (req, res) => {
  const { order, transactionId, summary } = await createPendingOrder({
    buyer: req.user,
    productIds: req.body?.productIds,
    couponCode: req.body?.couponCode,
  });
  const session = await initiateStripeCheckoutSession({ order, transactionId, buyer: req.user });
  return sendSuccess(
    res,
    { ...session, order: { id: order.id, orderNumber: order.orderNumber }, summary },
    "Stripe checkout session initiated",
    201
  );
});

router.get("/buyer/mine", verifyToken, verifyBuyer, async (req, res) => {
  const data = await listBuyerOrders(req.user.id);
  return sendSuccess(res, data, "Buyer orders retrieved");
});

router.get("/seller/sales", verifyToken, verifySeller, async (req, res) => {
  const result = await listSellerSales(req.user.id, req.query);
  return sendSuccess(res, result.items, "Seller sales retrieved", 200, { ...result.meta, summary: result.summary });
});

router.get("/admin/all", verifyToken, verifyAdmin, async (req, res) => {
  const result = await listAdminOrders(req.query);
  return sendSuccess(res, result.items, "Admin orders retrieved", 200, result.meta);
});

export default router;
