import { Router } from "express";
import { verifyAdmin, verifyBuyer, verifySeller, verifyToken } from "../../middlewares/auth.middleware.js";
import { sendSuccess } from "../../utils/response.js";
import { initiateStripeCheckoutSession } from "../payments/payments.service.js";
import {
  buildOrderSummary,
  createPendingOrder,
  getBuyerOrderDetail,
  listAdminOrders,
  listBuyerOrders,
  listSellerSales,
} from "./orders.service.js";

const router = Router();

// Server-side authoritative order summary calculation (buyers only)
router.post("/summary", verifyToken, verifyBuyer, async (req, res) => {
  const data = await buildOrderSummary({
    productIds: req.body?.productIds,
    couponCode: req.body?.couponCode,
    buyerId: req.user.id,
  });
  return sendSuccess(res, data, "Order summary calculated");
});

// Checkout initiation (Buyers ONLY — creates pending order & calls Stripe Checkout Session)
router.post("/checkout", verifyToken, verifyBuyer, async (req, res) => {
  const { order, transactionId, summary } = await createPendingOrder({
    buyer: req.user,
    productIds: req.body?.productIds,
    couponCode: req.body?.couponCode,
  });

  const session = await initiateStripeCheckoutSession({
    order,
    transactionId,
    buyer: req.user,
  });

  return sendSuccess(res, { ...session, order: { id: order.id, orderNumber: order.orderNumber }, summary }, "Stripe checkout session initiated", 201);
});

// Buyer orders
router.get("/my", verifyToken, verifyBuyer, async (req, res) => {
  const result = await listBuyerOrders(req.user.id, req.query);
  return sendSuccess(res, result.items, "Buyer orders retrieved", 200, result.meta);
});

router.get("/my/:identifier", verifyToken, verifyBuyer, async (req, res) => {
  const data = await getBuyerOrderDetail(req.user.id, req.params.identifier);
  return sendSuccess(res, data, "Order details retrieved");
});

// Seller sales & earnings (10% commission / 90% net)
router.get("/seller/sales", verifyToken, verifySeller, async (req, res) => {
  const result = await listSellerSales(req.user.id, req.query);
  return sendSuccess(res, result.items, "Seller sales retrieved", 200, {
    ...result.meta,
    summary: result.summary,
  });
});

// Admin orders (separate from payments; NO manual mark-as-paid endpoint!)
router.get("/admin/all", verifyToken, verifyAdmin, async (req, res) => {
  const result = await listAdminOrders(req.query);
  return sendSuccess(res, result.items, "Admin orders retrieved", 200, result.meta);
});

export default router;
