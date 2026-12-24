import { ObjectId } from "mongodb";
import { COLLECTIONS, getCollection } from "../../config/db.js";
import { env } from "../../config/env.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import { AppError, escapeRegex, roundMoney } from "../../utils/response.js";
import { markCouponUsed } from "../coupons/coupons.service.js";

function getSslUrls() {
  const base = env.SSLCOMMERZ_IS_LIVE
    ? "https://securepay.sslcommerz.com"
    : "https://sandbox.sslcommerz.com";
  return {
    initUrl: `${base}/gwprocess/v4/api.php`,
    validateUrl: `${base}/validator/api/validationserverAPI.php`,
  };
}

export async function initiateSslCommerzSession({ order, transactionId, buyer }) {
  if (!env.SSLCOMMERZ_STORE_ID || !env.SSLCOMMERZ_STORE_PASSWORD) {
    throw new AppError(
      "SSLCommerz credentials are not configured on the server yet. Add SSLCOMMERZ_STORE_ID and SSLCOMMERZ_STORE_PASSWORD to server/.env.",
      503,
      "PAYMENT_NOT_CONFIGURED"
    );
  }

  const { initUrl } = getSslUrls();
  const callbackBase = `${env.API_PUBLIC_URL}/api/payments/sslcommerz`;
  const productNames = order.items.map((i) => i.title).join(", ").slice(0, 200) || "Digital Asset";

  const form = new URLSearchParams({
    store_id: env.SSLCOMMERZ_STORE_ID,
    store_passwd: env.SSLCOMMERZ_STORE_PASSWORD,
    total_amount: String(order.gatewayAmountBdt.toFixed(2)),
    currency: "BDT",
    tran_id: transactionId,
    success_url: `${callbackBase}/success?tran_id=${encodeURIComponent(transactionId)}`,
    fail_url: `${callbackBase}/fail?tran_id=${encodeURIComponent(transactionId)}`,
    cancel_url: `${callbackBase}/cancel?tran_id=${encodeURIComponent(transactionId)}`,
    ipn_url: `${callbackBase}/ipn`,
    shipping_method: "NO",
    product_name: productNames,
    product_category: "Digital Goods",
    product_profile: "non-physical-goods",
    cus_name: buyer.name || "PixelMart Buyer",
    cus_email: buyer.email || "buyer@pixelmart.dev",
    cus_add1: "Digital Delivery",
    cus_city: "Dhaka",
    cus_postcode: "1000",
    cus_country: "Bangladesh",
    cus_phone: buyer.phone || "01700000000",
    value_a: String(order._id),
    value_b: order.orderNumber,
    value_c: String(buyer.id),
  });

  const response = await fetch(initUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
    signal: AbortSignal.timeout(15_000),
  });

  const data = await response.json();
  if (!response.ok || data?.status !== "SUCCESS" || !data?.GatewayPageURL) {
    console.error("[SSLCommerz Init Failed]", data?.status, data?.failedreason);
    throw new AppError(
      data?.failedreason || "Unable to initiate SSLCommerz payment session.",
      502,
      "SSLCOMMERZ_INIT_FAILED"
    );
  }

  const paymentsCol = getCollection(COLLECTIONS.PAYMENTS);
  const now = new Date();
  await paymentsCol.insertOne({
    transactionId,
    orderId: String(order._id),
    orderNumber: order.orderNumber,
    buyerId: String(buyer.id),
    buyerEmail: buyer.email,
    gateway: "sslcommerz",
    amount: order.finalAmount,
    gatewayAmountBdt: order.gatewayAmountBdt,
    currency: "USD",
    gatewayCurrency: "BDT",
    status: "pending",
    gatewaySessionId: data.sessionkey || "",
    validationMeta: {},
    validatedAt: null,
    createdAt: now,
    updatedAt: now,
  });

  return {
    gatewayUrl: data.GatewayPageURL,
    transactionId,
    orderNumber: order.orderNumber,
    sessionKey: data.sessionkey || "",
  };
}

async function validateWithSslCommerzServer(valId) {
  const { validateUrl } = getSslUrls();
  const url =
    `${validateUrl}?val_id=${encodeURIComponent(valId)}` +
    `&store_id=${encodeURIComponent(env.SSLCOMMERZ_STORE_ID)}` +
    `&store_passwd=${encodeURIComponent(env.SSLCOMMERZ_STORE_PASSWORD)}` +
    `&format=json`;

  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) {
    throw new AppError("Failed to contact SSLCommerz validation server.", 502, "VALIDATION_SERVER_ERROR");
  }
  return response.json();
}

export async function finalizeValidatedPayment({ valId, tranId }) {
  if (!valId || !tranId) {
    throw new AppError("Missing payment validation parameters.", 400, "MISSING_PAYMENT_PARAMS");
  }

  const paymentsCol = getCollection(COLLECTIONS.PAYMENTS);
  const ordersCol = getCollection(COLLECTIONS.ORDERS);
  const productsCol = getCollection(COLLECTIONS.PRODUCTS);

  const payment = await paymentsCol.findOne({ transactionId: String(tranId) });
  if (!payment) {
    throw new AppError("Transaction record not found.", 404, "PAYMENT_NOT_FOUND");
  }

  // Idempotent return if already validated
  if (payment.status === "paid") {
    return { status: "paid", orderNumber: payment.orderNumber, tranId: payment.transactionId };
  }

  // Mandatory server-to-server validation against SSLCommerz Validation API
  const validation = await validateWithSslCommerzServer(valId);
  const isValidStatus = validation?.status === "VALID" || validation?.status === "VALIDATED";
  const matchedTranId = String(validation?.tran_id || "") === String(payment.transactionId);
  const paidAmount = Number(validation?.amount || 0);
  const expectedAmount = Number(payment.gatewayAmountBdt || 0);
  const amountMatches = Math.abs(paidAmount - expectedAmount) <= 1.5;

  if (!isValidStatus || !matchedTranId || !amountMatches) {
    await paymentsCol.updateOne(
      { _id: payment._id, status: { $ne: "paid" } },
      {
        $set: {
          status: "failed",
          validationMeta: {
            gatewayStatus: validation?.status || "INVALID",
            verifiedAt: new Date(),
            reason: !matchedTranId ? "tran_id mismatch" : !amountMatches ? "amount mismatch" : "invalid status",
          },
          updatedAt: new Date(),
        },
      }
    );
    await ordersCol.updateOne(
      { _id: new ObjectId(payment.orderId), paymentStatus: { $ne: "paid" } },
      { $set: { orderStatus: "failed", paymentStatus: "failed", updatedAt: new Date() } }
    );
    return { status: "failed", orderNumber: payment.orderNumber, tranId: payment.transactionId };
  }

  // Sanitized non-sensitive audit metadata only (NEVER store card numbers, secrets, or store password)
  const sanitizedMeta = {
    valId: String(validation.val_id || "").slice(0, 80),
    bankTranId: String(validation.bank_tran_id || "").slice(0, 80),
    cardType: String(validation.card_type || "").slice(0, 60),
    cardIssuer: String(validation.card_issuer || "").slice(0, 80),
    gatewayStatus: String(validation.status || ""),
    currency: String(validation.currency || "BDT"),
    amountVerified: roundMoney(paidAmount),
    riskLevel: String(validation.risk_level ?? "0"),
  };

  const now = new Date();
  // Atomic guard prevents double-counting product sales on duplicate redirect + IPN callbacks
  const updatedPayment = await paymentsCol.findOneAndUpdate(
    { _id: payment._id, status: { $ne: "paid" } },
    {
      $set: {
        status: "paid",
        validationMeta: sanitizedMeta,
        validatedAt: now,
        updatedAt: now,
      },
    },
    { returnDocument: "after" }
  );

  if (updatedPayment) {
    const order = await ordersCol.findOneAndUpdate(
      { _id: new ObjectId(payment.orderId) },
      { $set: { orderStatus: "paid", paymentStatus: "paid", updatedAt: now } },
      { returnDocument: "after" }
    );

    if (order) {
      // Increment totalSales for every purchased product
      await Promise.all(
        (order.items || []).map((item) => {
          if (!ObjectId.isValid(item.productId)) return null;
          return productsCol.updateOne(
            { _id: new ObjectId(item.productId) },
            { $inc: { totalSales: item.quantity || 1 } }
          );
        })
      );

      if (order.couponCode) {
        await markCouponUsed(order.couponCode, order.buyerId);
      }
    }
  }

  return { status: "paid", orderNumber: payment.orderNumber, tranId: payment.transactionId };
}

export async function markPaymentOutcome({ tranId, outcome }) {
  const safeStatus = outcome === "cancelled" ? "cancelled" : "failed";
  const paymentsCol = getCollection(COLLECTIONS.PAYMENTS);
  const ordersCol = getCollection(COLLECTIONS.ORDERS);

  const payment = await paymentsCol.findOne({ transactionId: String(tranId) });
  if (!payment) return { status: safeStatus, orderNumber: "", tranId: String(tranId || "") };

  if (payment.status !== "paid") {
    const now = new Date();
    await paymentsCol.updateOne(
      { _id: payment._id, status: { $ne: "paid" } },
      { $set: { status: safeStatus, updatedAt: now } }
    );
    await ordersCol.updateOne(
      { _id: new ObjectId(payment.orderId), paymentStatus: { $ne: "paid" } },
      { $set: { orderStatus: safeStatus, paymentStatus: safeStatus, updatedAt: now } }
    );
  }

  return { status: payment.status === "paid" ? "paid" : safeStatus, orderNumber: payment.orderNumber, tranId: payment.transactionId };
}

export async function listAdminPayments(query) {
  const paymentsCol = getCollection(COLLECTIONS.PAYMENTS);
  const { page, limit, skip } = parsePagination(query, { defaultLimit: 12, maxLimit: 50 });

  const filter = {};
  if (query.status && query.status !== "all") {
    filter.status = String(query.status);
  }
  if (query.search) {
    const rx = new RegExp(escapeRegex(String(query.search).trim()), "i");
    filter.$or = [{ transactionId: rx }, { orderNumber: rx }, { buyerEmail: rx }];
  }

  const [docs, total] = await Promise.all([
    paymentsCol.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    paymentsCol.countDocuments(filter),
  ]);

  return {
    items: docs.map((p) => ({
      id: String(p._id),
      transactionId: p.transactionId,
      orderId: p.orderId,
      orderNumber: p.orderNumber,
      buyerEmail: p.buyerEmail,
      gateway: p.gateway,
      amount: roundMoney(p.amount),
      currency: p.currency || "USD",
      gatewayAmountBdt: roundMoney(p.gatewayAmountBdt || 0),
      status: p.status,
      validationMeta: p.validationMeta || {},
      validatedAt: p.validatedAt || null,
      createdAt: p.createdAt,
    })),
    meta: buildPaginationMeta({ total, page, limit }),
  };
}
