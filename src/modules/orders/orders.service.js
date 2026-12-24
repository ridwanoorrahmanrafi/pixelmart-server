import crypto from "node:crypto";
import { ObjectId } from "mongodb";
import { COLLECTIONS, getCollection } from "../../config/db.js";
import { env } from "../../config/env.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import { AppError, escapeRegex, roundMoney } from "../../utils/response.js";
import { parseObjectId } from "../../utils/validate.js";
import { validateCouponForBuyer } from "../coupons/coupons.service.js";

const COMMISSION_RATE = 0.10; // 10% platform commission / 90% seller net earnings

export async function buildOrderSummary({ productIds, couponCode, buyerId }) {
  const uniqueIds = [...new Set((productIds || []).map(String).filter((id) => ObjectId.isValid(id)))];
  if (uniqueIds.length === 0) {
    throw new AppError("Please select at least one approved digital product.", 400, "EMPTY_CART");
  }

  const products = await getCollection(COLLECTIONS.PRODUCTS)
    .find({ _id: { $in: uniqueIds.map((id) => new ObjectId(id)) }, status: "approved" })
    .toArray();

  if (products.length === 0) {
    throw new AppError("No valid approved products found for checkout.", 400, "PRODUCTS_UNAVAILABLE");
  }

  let regularSubtotal = 0;
  let productDiscountTotal = 0;
  let afterProductDiscount = 0;

  const items = products.map((p) => {
    const unitPrice = roundMoney(p.price);
    const hasDiscount = p.discountPrice !== null && p.discountPrice !== undefined && p.discountPrice < p.price;
    const chargedPrice = hasDiscount ? roundMoney(p.discountPrice) : unitPrice;
    const itemDiscount = roundMoney(unitPrice - chargedPrice);

    regularSubtotal += unitPrice;
    productDiscountTotal += itemDiscount;
    afterProductDiscount += chargedPrice;

    return {
      productId: String(p._id),
      title: p.title,
      slug: p.slug,
      thumbnailUrl: p.thumbnailUrl,
      categoryName: p.categoryName,
      fileType: p.fileType,
      sellerId: String(p.sellerId),
      sellerName: p.sellerName,
      unitPrice,
      discountPrice: hasDiscount ? chargedPrice : null,
      quantity: 1,
      grossAmount: chargedPrice,
      purchasedVersion: p.version || "1.0.0",
    };
  });

  regularSubtotal = roundMoney(regularSubtotal);
  productDiscountTotal = roundMoney(productDiscountTotal);
  afterProductDiscount = roundMoney(afterProductDiscount);

  let appliedCoupon = null;
  let couponDiscountAmount = 0;
  if (couponCode && String(couponCode).trim()) {
    appliedCoupon = await validateCouponForBuyer({
      code: couponCode,
      orderAmount: afterProductDiscount,
      buyerId,
    });
    couponDiscountAmount = appliedCoupon?.discountAmount || 0;
  }

  const totalDiscount = roundMoney(productDiscountTotal + couponDiscountAmount);
  const finalAmount = roundMoney(Math.max(1, afterProductDiscount - couponDiscountAmount));

  // Distribute coupon discount proportionally across line items before 10%/90% split
  const allocatedItems = items.map((item) => {
    const share = afterProductDiscount > 0 ? item.grossAmount / afterProductDiscount : 1 / items.length;
    const itemCouponCut = roundMoney(couponDiscountAmount * share);
    const netGross = roundMoney(Math.max(0, item.grossAmount - itemCouponCut));
    const commissionAmount = roundMoney(netGross * COMMISSION_RATE);
    const netAmount = roundMoney(netGross - commissionAmount);

    return {
      ...item,
      grossAmount: netGross,
      commissionAmount,
      netAmount,
      lastDownloadedAt: null,
      downloadCount: 0,
    };
  });

  return {
    items: allocatedItems,
    subtotal: regularSubtotal,
    productDiscountAmount: productDiscountTotal,
    couponCode: appliedCoupon?.code || null,
    couponDiscountAmount,
    discountAmount: totalDiscount,
    finalAmount,
    amountBdt: roundMoney(finalAmount * env.SSLCOMMERZ_BDT_RATE),
    currency: "USD",
    gatewayCurrency: "BDT",
  };
}

export async function createPendingOrder({ buyer, productIds, couponCode }) {
  const summary = await buildOrderSummary({ productIds, couponCode, buyerId: buyer.id });

  const suffix = crypto.randomBytes(3).toString("hex").toUpperCase();
  const orderNumber = `PM-${Date.now().toString(36).toUpperCase()}-${suffix}`;
  const transactionId = `TXN-${Date.now()}-${suffix}`;
  const now = new Date();

  const orderDoc = {
    orderNumber,
    buyerId: String(buyer.id),
    buyerEmail: buyer.email,
    buyerName: buyer.name,
    items: summary.items,
    subtotal: summary.subtotal,
    productDiscountAmount: summary.productDiscountAmount,
    couponCode: summary.couponCode,
    couponDiscountAmount: summary.couponDiscountAmount,
    discountAmount: summary.discountAmount,
    finalAmount: summary.finalAmount,
    gatewayAmountBdt: summary.amountBdt,
    currency: "USD",
    paymentGateway: "sslcommerz",
    orderStatus: "pending",
    paymentStatus: "pending",
    paymentRef: transactionId,
    createdAt: now,
    updatedAt: now,
  };

  const ordersCol = getCollection(COLLECTIONS.ORDERS);
  const res = await ordersCol.insertOne(orderDoc);

  return {
    order: { ...orderDoc, _id: res.insertedId, id: String(res.insertedId) },
    transactionId,
    summary,
  };
}

export async function listBuyerOrders(buyerId, query) {
  const orders = getCollection(COLLECTIONS.ORDERS);
  const products = getCollection(COLLECTIONS.PRODUCTS);
  const { page, limit, skip } = parsePagination(query, { defaultLimit: 10, maxLimit: 50 });

  const filter = { buyerId: String(buyerId) };
  if (query.status && query.status !== "all") filter.orderStatus = String(query.status);

  const [docs, total] = await Promise.all([
    orders.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    orders.countDocuments(filter),
  ]);

  // Attach latest product versions so Buyer sees update notifications (Optional 5)
  const productIds = [
    ...new Set(
      docs.flatMap((o) => (o.items || []).map((i) => i.productId)).filter((id) => ObjectId.isValid(id))
    ),
  ].map((id) => new ObjectId(id));

  const prodDocs =
    productIds.length > 0
      ? await products
          .find(
            { _id: { $in: productIds } },
            { projection: { version: 1, updateHistory: { $slice: -1 }, lastUpdatedAt: 1 } }
          )
          .toArray()
      : [];
  const versionMap = new Map(prodDocs.map((p) => [String(p._id), p]));

  return {
    items: docs.map((o) => ({
      id: String(o._id),
      orderNumber: o.orderNumber,
      items: (o.items || []).map((i) => {
        const prod = versionMap.get(i.productId);
        const latestVersion = prod?.version || i.purchasedVersion || "1.0.0";
        const hasUpdate = o.paymentStatus === "paid" && latestVersion !== (i.purchasedVersion || "1.0.0");
        return {
          ...i,
          latestVersion,
          hasUpdate,
          latestUpdateNote: hasUpdate ? prod?.updateHistory?.[0]?.note || "New version released." : "",
        };
      }),
      subtotal: roundMoney(o.subtotal),
      discountAmount: roundMoney(o.discountAmount),
      couponCode: o.couponCode || null,
      finalAmount: roundMoney(o.finalAmount),
      paymentGateway: o.paymentGateway,
      paymentRef: o.paymentRef,
      orderStatus: o.orderStatus,
      paymentStatus: o.paymentStatus,
      createdAt: o.createdAt,
      updatedAt: o.updatedAt,
    })),
    meta: buildPaginationMeta({ total, page, limit }),
  };
}

export async function getBuyerOrderDetail(buyerId, orderIdOrNumber) {
  const orders = getCollection(COLLECTIONS.ORDERS);
  const query = ObjectId.isValid(String(orderIdOrNumber))
    ? { _id: new ObjectId(String(orderIdOrNumber)) }
    : { orderNumber: String(orderIdOrNumber) };
  const order = await orders.findOne(query);
  if (!order) throw new AppError("Order not found.", 404, "ORDER_NOT_FOUND");
  if (String(order.buyerId) !== String(buyerId)) {
    throw new AppError("You can only view your own orders.", 403, "FORBIDDEN");
  }

  const payment = await getCollection(COLLECTIONS.PAYMENTS).findOne(
    { orderId: String(order._id) },
    { projection: { validationMeta: 0 } }
  );

  return {
    order: {
      id: String(order._id),
      orderNumber: order.orderNumber,
      buyerName: order.buyerName,
      buyerEmail: order.buyerEmail,
      items: order.items,
      subtotal: roundMoney(order.subtotal),
      discountAmount: roundMoney(order.discountAmount),
      couponCode: order.couponCode || null,
      finalAmount: roundMoney(order.finalAmount),
      paymentGateway: order.paymentGateway,
      paymentRef: order.paymentRef,
      orderStatus: order.orderStatus,
      paymentStatus: order.paymentStatus,
      createdAt: order.createdAt,
    },
    payment: payment
      ? {
          transactionId: payment.transactionId,
          gateway: payment.gateway,
          amount: payment.amount,
          currency: payment.currency,
          status: payment.status,
          validatedAt: payment.validatedAt,
        }
      : null,
  };
}

export async function listSellerSales(sellerId, query) {
  const orders = getCollection(COLLECTIONS.ORDERS);
  const { page, limit, skip } = parsePagination(query, { defaultLimit: 10, maxLimit: 50 });
  const sellerStr = String(sellerId);

  const pipeline = [
    { $match: { paymentStatus: "paid", "items.sellerId": sellerStr } },
    { $unwind: "$items" },
    { $match: { "items.sellerId": sellerStr } },
    { $sort: { createdAt: -1 } },
    {
      $facet: {
        items: [
          { $skip: skip },
          { $limit: limit },
          {
            $project: {
              _id: 0,
              orderId: { $toString: "$_id" },
              orderNumber: 1,
              purchaseDate: "$createdAt",
              productId: "$items.productId",
              productTitle: "$items.title",
              thumbnailUrl: "$items.thumbnailUrl",
              quantity: "$items.quantity",
              grossSale: "$items.grossAmount",
              commission: "$items.commissionAmount",
              netEarnings: "$items.netAmount",
            },
          },
        ],
        summary: [
          {
            $group: {
              _id: null,
              totalCount: { $sum: 1 },
              totalGross: { $sum: "$items.grossAmount" },
              totalCommission: { $sum: "$items.commissionAmount" },
              totalNet: { $sum: "$items.netAmount" },
            },
          },
        ],
      },
    },
  ];

  const [result] = await orders.aggregate(pipeline).toArray();
  const sum = result?.summary?.[0] || {
    totalCount: 0,
    totalGross: 0,
    totalCommission: 0,
    totalNet: 0,
  };

  return {
    items: (result?.items || []).map((r) => ({
      ...r,
      grossSale: roundMoney(r.grossSale),
      commission: roundMoney(r.commission),
      netEarnings: roundMoney(r.netEarnings),
    })),
    summary: {
      totalOrders: sum.totalCount,
      totalGrossSales: roundMoney(sum.totalGross),
      platformCommission: roundMoney(sum.totalCommission),
      estimatedNetEarnings: roundMoney(sum.totalNet),
      commissionRate: 0.10,
      sellerShareRate: 0.90,
    },
    meta: buildPaginationMeta({ total: sum.totalCount, page, limit }),
  };
}

export async function listAdminOrders(query) {
  const orders = getCollection(COLLECTIONS.ORDERS);
  const { page, limit, skip } = parsePagination(query, { defaultLimit: 12, maxLimit: 50 });

  const filter = {};
  if (query.status && query.status !== "all") {
    filter.orderStatus = String(query.status);
  }
  if (query.search) {
    const rx = new RegExp(escapeRegex(String(query.search).trim()), "i");
    filter.$or = [{ orderNumber: rx }, { buyerEmail: rx }, { buyerName: rx }];
  }

  const [docs, total] = await Promise.all([
    orders.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    orders.countDocuments(filter),
  ]);

  return {
    items: docs.map((o) => ({
      id: String(o._id),
      orderNumber: o.orderNumber,
      buyerId: o.buyerId,
      buyerName: o.buyerName,
      buyerEmail: o.buyerEmail,
      items: o.items,
      itemCount: (o.items || []).length,
      subtotal: roundMoney(o.subtotal),
      discountAmount: roundMoney(o.discountAmount),
      couponCode: o.couponCode || null,
      finalAmount: roundMoney(o.finalAmount),
      paymentGateway: o.paymentGateway,
      paymentRef: o.paymentRef,
      orderStatus: o.orderStatus,
      paymentStatus: o.paymentStatus,
      createdAt: o.createdAt,
      updatedAt: o.updatedAt,
    })),
    meta: buildPaginationMeta({ total, page, limit }),
  };
}
