import { ObjectId } from "mongodb";
import Stripe from "stripe";
import { COLLECTIONS, getCollection } from "../../config/db.js";
import { env } from "../../config/env.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import { AppError, escapeRegex, roundMoney } from "../../utils/response.js";
import { markCouponUsed } from "../coupons/coupons.service.js";

let stripeClient = null;

function getStripe() {
  if (!env.STRIPE_SECRET_KEY) {
    throw new AppError(
      "Stripe is not configured on the server yet. Add STRIPE_SECRET_KEY (test key starting with sk_test_) in server/.env or Vercel Environment Variables.",
      503,
      "PAYMENT_NOT_CONFIGURED"
    );
  }
  if (!stripeClient) {
    stripeClient = new Stripe(env.STRIPE_SECRET_KEY);
  }
  return stripeClient;
}

function toCents(usdAmount) {
  return Math.round((Number(usdAmount) || 0) * 100);
}

export async function initiateStripeCheckoutSession({ order, transactionId, buyer }) {
  const stripe = getStripe();
  const amountCents = toCents(order.finalAmount);

  if (amountCents < 50) {
    throw new AppError("Order total must be at least $0.50 for Stripe checkout.", 400, "AMOUNT_TOO_LOW");
  }

  const productSummary = order.items.map((i) => i.title).join(", ").slice(0, 120) || "PixelMart Digital Assets";
  const description =
    order.discountAmount > 0
      ? `Includes $${order.discountAmount.toFixed(2)} savings${order.couponCode ? ` (coupon ${order.couponCode})` : ""}`
      : `${order.items.length} digital asset${order.items.length === 1 ? "" : "s"}`;

  // Charge authoritative server-computed finalAmount so coupons and discounts match Stripe receipt exactly
  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    customer_email: buyer.email || undefined,
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: amountCents,
          product_data: {
            name: order.items.length === 1 ? order.items[0].title : `PixelMart Order ${order.orderNumber}`,
            description: `${productSummary} — ${description}`.slice(0, 280),
          },
        },
      },
    ],
    metadata: {
      orderId: String(order._id),
      orderNumber: order.orderNumber,
      transactionId,
      buyerId: String(buyer.id),
    },
    success_url: `${env.CLIENT_URL}/payment/success?session_id={CHECKOUT_SESSION_ID}&order=${encodeURIComponent(order.orderNumber)}&tranId=${encodeURIComponent(transactionId)}`,
    cancel_url: `${env.CLIENT_URL}/payment/cancelled?order=${encodeURIComponent(order.orderNumber)}&tranId=${encodeURIComponent(transactionId)}`,
  });

  if (!session?.url) {
    throw new AppError("Stripe did not return a checkout URL.", 502, "STRIPE_INIT_FAILED");
  }

  const paymentsCol = getCollection(COLLECTIONS.PAYMENTS);
  const now = new Date();
  await paymentsCol.insertOne({
    transactionId,
    orderId: String(order._id),
    orderNumber: order.orderNumber,
    buyerId: String(buyer.id),
    buyerEmail: buyer.email,
    gateway: "stripe",
    amount: order.finalAmount,
    currency: "USD",
    status: "pending",
    gatewaySessionId: session.id,
    validationMeta: {},
    validatedAt: null,
    createdAt: now,
    updatedAt: now,
  });

  return {
    gatewayUrl: session.url,
    transactionId,
    orderNumber: order.orderNumber,
    sessionId: session.id,
  };
}

async function applyVerifiedPaidSession(session, payment) {
  const paymentsCol = getCollection(COLLECTIONS.PAYMENTS);
  const ordersCol = getCollection(COLLECTIONS.ORDERS);
  const productsCol = getCollection(COLLECTIONS.PRODUCTS);

  const expectedCents = toCents(payment.amount);
  const actualCents = Number(session.amount_total || 0);
  const isPaid = session.payment_status === "paid";
  const matchedTran = String(session.metadata?.transactionId || "") === String(payment.transactionId);
  const amountMatches = actualCents === expectedCents;

  if (!isPaid || !matchedTran || !amountMatches) {
    await paymentsCol.updateOne(
      { _id: payment._id, status: { $ne: "paid" } },
      {
        $set: {
          status: "failed",
          validationMeta: {
            stripeSessionId: String(session.id || ""),
            paymentStatus: String(session.payment_status || "unpaid"),
            reason: !matchedTran
              ? "transaction mismatch"
              : !amountMatches
                ? "amount mismatch"
                : "payment not settled",
            checkedAt: new Date(),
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

  // Non-sensitive sanitized audit fields only (never store card numbers or secrets)
  const sanitizedMeta = {
    stripeSessionId: String(session.id || ""),
    paymentIntentId: typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id || "",
    paymentStatus: String(session.payment_status || "paid"),
    currency: String(session.currency || "usd").toUpperCase(),
    amountVerified: roundMoney(actualCents / 100),
    mode: String(session.mode || "payment"),
  };

  const now = new Date();
  // Atomic conditional update prevents double-counting sales if both verify endpoint & webhook run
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

  return {
    status: "paid",
    orderNumber: payment.orderNumber,
    tranId: payment.transactionId,
    amount: payment.amount,
  };
}

export async function verifyStripeCheckoutSession({ sessionId, buyerId }) {
  if (!sessionId || typeof sessionId !== "string") {
    throw new AppError("Stripe session_id is required.", 400, "MISSING_SESSION_ID");
  }

  const paymentsCol = getCollection(COLLECTIONS.PAYMENTS);
  const payment = await paymentsCol.findOne({ gatewaySessionId: sessionId });
  if (!payment) {
    throw new AppError("Payment session record not found.", 404, "PAYMENT_NOT_FOUND");
  }

  if (buyerId && String(payment.buyerId) !== String(buyerId)) {
    throw new AppError("You can only verify your own payment session.", 403, "FORBIDDEN");
  }

  if (payment.status === "paid") {
    return {
      status: "paid",
      orderNumber: payment.orderNumber,
      tranId: payment.transactionId,
      amount: payment.amount,
    };
  }

  const stripe = getStripe();
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  return applyVerifiedPaidSession(session, payment);
}

export async function handleStripeWebhookEvent(rawBody, signature) {
  const stripe = getStripe();
  if (!env.STRIPE_WEBHOOK_SECRET) {
    throw new AppError("STRIPE_WEBHOOK_SECRET is not configured.", 503, "WEBHOOK_NOT_CONFIGURED");
  }

  let event;
  try {
    event = stripe.webhooks.constructEvent(rawBody, signature, env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    throw new AppError(`Invalid Stripe webhook signature: ${err.message}`, 400, "INVALID_SIGNATURE");
  }

  const paymentsCol = getCollection(COLLECTIONS.PAYMENTS);

  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    const session = event.data.object;
    const payment = await paymentsCol.findOne({ gatewaySessionId: session.id });
    if (payment) {
      await applyVerifiedPaidSession(session, payment);
    }
  } else if (event.type === "checkout.session.expired") {
    const session = event.data.object;
    const tranId = session.metadata?.transactionId;
    if (tranId) {
      await markPaymentOutcome({ tranId, outcome: "cancelled" });
    }
  } else if (event.type === "checkout.session.async_payment_failed") {
    const session = event.data.object;
    const tranId = session.metadata?.transactionId;
    if (tranId) {
      await markPaymentOutcome({ tranId, outcome: "failed" });
    }
  }

  return { received: true, type: event.type };
}

export async function markPaymentOutcome({ tranId, outcome, buyerId = null }) {
  const safeStatus = outcome === "cancelled" ? "cancelled" : "failed";
  const paymentsCol = getCollection(COLLECTIONS.PAYMENTS);
  const ordersCol = getCollection(COLLECTIONS.ORDERS);

  const payment = await paymentsCol.findOne({ transactionId: String(tranId) });
  if (!payment) return { status: safeStatus, orderNumber: "", tranId: String(tranId || "") };

  if (buyerId && String(payment.buyerId) !== String(buyerId)) {
    throw new AppError("Forbidden payment reference.", 403, "FORBIDDEN");
  }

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

  return {
    status: payment.status === "paid" ? "paid" : safeStatus,
    orderNumber: payment.orderNumber,
    tranId: payment.transactionId,
  };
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
      gateway: p.gateway || "stripe",
      amount: roundMoney(p.amount),
      currency: p.currency || "USD",
      status: p.status,
      validationMeta: p.validationMeta || {},
      validatedAt: p.validatedAt || null,
      createdAt: p.createdAt,
    })),
    meta: buildPaginationMeta({ total, page, limit }),
  };
}
