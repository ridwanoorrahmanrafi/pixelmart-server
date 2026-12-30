import express, { Router } from "express";
import { verifyAdmin, verifyBuyer, verifyToken } from "../../middlewares/auth.middleware.js";
import { sendSuccess } from "../../utils/response.js";
import {
  handleStripeWebhookEvent,
  listAdminPayments,
  markPaymentOutcome,
  verifyStripeCheckoutSession,
} from "./payments.service.js";

const router = Router();

router.post("/stripe/verify", verifyToken, verifyBuyer, async (req, res) => {
  const sessionId = req.body?.sessionId || req.body?.session_id;
  const data = await verifyStripeCheckoutSession({ sessionId, buyerId: req.user.id });
  return sendSuccess(res, data, data.status === "paid" ? "Payment verified" : "Payment verification failed");
});

router.post("/stripe/cancel", verifyToken, verifyBuyer, async (req, res) => {
  const data = await markPaymentOutcome({ tranId: req.body?.tranId, outcome: "cancelled", buyerId: req.user.id });
  return sendSuccess(res, data, "Checkout session cancelled");
});

router.post("/stripe/webhook", express.raw({ type: "application/json" }), async (req, res) => {
  const signature = req.headers["stripe-signature"];
  const data = await handleStripeWebhookEvent(req.body, signature);
  return res.status(200).json(data);
});

router.get("/admin/all", verifyToken, verifyAdmin, async (req, res) => {
  const result = await listAdminPayments(req.query);
  return sendSuccess(res, result.items, "Admin payment logs retrieved", 200, result.meta);
});

export default router;
