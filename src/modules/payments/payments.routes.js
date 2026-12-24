import { Router } from "express";
import { env } from "../../config/env.js";
import { verifyAdmin, verifyToken } from "../../middlewares/auth.middleware.js";
import { sendSuccess } from "../../utils/response.js";
import {
  finalizeValidatedPayment,
  listAdminPayments,
  markPaymentOutcome,
} from "./payments.service.js";

const router = Router();

// SSLCommerz redirects via POST (and sometimes GET in sandbox testing)
async function handleSuccessCallback(req, res) {
  const valId = req.body?.val_id || req.query?.val_id;
  const tranId = req.body?.tran_id || req.query?.tran_id;
  try {
    const result = await finalizeValidatedPayment({ valId, tranId });
    const targetPath = result.status === "paid" ? "/payment/success" : "/payment/failed";
    return res.redirect(
      303,
      `${env.CLIENT_URL}${targetPath}?order=${encodeURIComponent(result.orderNumber || "")}&tranId=${encodeURIComponent(result.tranId || "")}`
    );
  } catch (err) {
    console.error("[SSLCommerz Success Callback Error]", err?.message || err);
    return res.redirect(
      303,
      `${env.CLIENT_URL}/payment/failed?tranId=${encodeURIComponent(tranId || "")}&reason=validation_error`
    );
  }
}

async function handleFailCallback(req, res) {
  const tranId = req.body?.tran_id || req.query?.tran_id;
  const result = await markPaymentOutcome({ tranId, outcome: "failed" });
  return res.redirect(
    303,
    `${env.CLIENT_URL}/payment/failed?order=${encodeURIComponent(result.orderNumber || "")}&tranId=${encodeURIComponent(result.tranId || "")}`
  );
}

async function handleCancelCallback(req, res) {
  const tranId = req.body?.tran_id || req.query?.tran_id;
  const result = await markPaymentOutcome({ tranId, outcome: "cancelled" });
  return res.redirect(
    303,
    `${env.CLIENT_URL}/payment/cancelled?order=${encodeURIComponent(result.orderNumber || "")}&tranId=${encodeURIComponent(result.tranId || "")}`
  );
}

router.post("/sslcommerz/success", handleSuccessCallback);
router.get("/sslcommerz/success", handleSuccessCallback);
router.post("/sslcommerz/fail", handleFailCallback);
router.get("/sslcommerz/fail", handleFailCallback);
router.post("/sslcommerz/cancel", handleCancelCallback);
router.get("/sslcommerz/cancel", handleCancelCallback);

// Server-to-server IPN callback
router.post("/sslcommerz/ipn", async (req, res) => {
  const valId = req.body?.val_id;
  const tranId = req.body?.tran_id;
  if (valId && tranId) {
    try {
      await finalizeValidatedPayment({ valId, tranId });
    } catch (err) {
      console.error("[SSLCommerz IPN Error]", err?.message || err);
    }
  }
  return res.status(200).json({ received: true });
});

// Admin payment audit log (separate from orders; non-sensitive metadata only)
router.get("/admin/all", verifyToken, verifyAdmin, async (req, res) => {
  const result = await listAdminPayments(req.query);
  return sendSuccess(res, result.items, "Admin payments retrieved", 200, result.meta);
});

export default router;
