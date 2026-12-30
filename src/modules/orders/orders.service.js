import crypto from "node:crypto";
import { ObjectId } from "mongodb";
import { COLLECTIONS, getCollection } from "../../config/db.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import { AppError, escapeRegex, roundMoney } from "../../utils/response.js";
import { sanitizeStringArray } from "../../utils/validate.js";
import { validateCouponForOrder } from "../coupons/coupons.service.js";

const PLATFORM_COMMISSION_RATE = 0.1;

export async function buildOrderSummary({ buyerId, productIds, couponCode }) {
  const uniqueIds = sanitizeStringArray(productIds, { maxItems: 15, maxLen: 40 });
  const oids = uniqueIds.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
  if (oids.length === 0) throw new AppError("Select at least one valid product.", 400, "EMPTY_CART");

  const products = await getCollection(COLLECTIONS.PRODUCTS)
    .find({ _id: { $in: oids }, status: "approved" })
    .toArray();
  if (products.length === 0) throw new AppError("No approved products found in cart.", 404, "PRODUCTS_NOT_FOUND");

  const alreadyOwnedDocs = await getCollection(COLLECTIONS.ORDERS)
    .find({
      buyerId: String(buyerId),
      paymentStatus: "paid",
      "items.productId": { $in: products.map((p) => String(p._id)) },
    })
    .project({ "items.productId": 1 })
    .toArray();
  const ownedSet = new Set();
  for (const ord of alreadyOwnedDocs) {
    for (const item of ord.items || []) ownedSet.add(item.productId);
  }
  const filteredProducts = products.filter((p) => !ownedSet.has(String(p._id)));
  if (filteredProducts.length === 0) {
    throw new AppError("You already own all selected products. Access them in My Purchases.", 400, "ALREADY_OWNED");
  }

  let subtotal = 0;
  let afterProductDiscounts = 0;
  const items = filteredProducts.map((p) => {
    const unitPrice = roundMoney(p.price);
    const hasDiscount = p.discountPrice !== null && p.discountPrice !== undefined && p.discountPrice < p.price;
    const effective = hasDiscount ? roundMoney(p.discountPrice) : unitPrice;
    const commission = roundMoney(effective * PLATFORM_COMMISSION_RATE);
    const net = roundMoney(effective - commission);

    subtotal += unitPrice;
    afterProductDiscounts += effective;

    return {
      productId: String(p._id),
      title: p.title,
      slug: p.slug,
      thumbnailUrl: p.thumbnailUrl || "",
      categoryName: p.categoryName || "Digital Asset",
      fileType: p.fileType || "ZIP",
      sellerId: String(p.sellerId),
      sellerName: p.sellerName || "PixelMart Creator",
      unitPrice,
      discountPrice: hasDiscount ? effective : null,
      quantity: 1,
      grossAmount: effective,
      commissionAmount: commission,
      netAmount: net,
      purchasedVersion: p.version || "1.0.0",
      lastDownloadedAt: null,
      downloadCount: 0,
    };
  });

  subtotal = roundMoney(subtotal);
  afterProductDiscounts = roundMoney(afterProductDiscounts);
  const productDiscountAmount = roundMoney(subtotal - afterProductDiscounts);

  let coupon = null;
  if (couponCode && String(couponCode).trim()) {
    coupon = await validateCouponForOrder(couponCode, afterProductDiscounts, buyerId);
  }
  const couponDiscountAmount = coupon ? roundMoney(coupon.discountAmount) : 0;
  const finalAmount = roundMoney(Math.max(0.5, afterProductDiscounts - couponDiscountAmount));

  return {
    items,
    subtotal,
    productDiscountAmount,
    couponCode: coupon?.code || null,
    couponDiscountAmount,
    discountAmount: roundMoney(productDiscountAmount + couponDiscountAmount),
    finalAmount,
    currency: "USD",
  };
}

export async function createPendingOrder({ buyer, productIds, couponCode }) {
  const summary = await buildOrderSummary({ buyerId: buyer.id, productIds, couponCode });
  const now = new Date();
  const orderNumber = `PM-${new Date().getFullYear()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
  const transactionId = `TXN-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

  const doc = {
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
    currency: "USD",
    paymentGateway: "stripe",
    orderStatus: "pending",
    paymentStatus: "pending",
    paymentRef: transactionId,
    createdAt: now,
    updatedAt: now,
  };

  const res = await getCollection(COLLECTIONS.ORDERS).insertOne(doc);
  return { order: { _id: res.insertedId, id: String(res.insertedId), ...doc }, transactionId, summary };
}

export async function listBuyerOrders(buyerId) {
  const orders = await getCollection(COLLECTIONS.ORDERS)
    .find({ buyerId: String(buyerId) })
    .sort({ createdAt: -1 })
    .toArray();

  const productIds = Array.from(
    new Set(orders.flatMap((o) => (o.items || []).map((i) => i.productId)).filter((id) => ObjectId.isValid(id)))
  );
  const products = productIds.length
    ? await getCollection(COLLECTIONS.PRODUCTS)
        .find(
          { _id: { $in: productIds.map((id) => new ObjectId(id)) } },
          { projection: { version: 1, updateHistory: 1, lastUpdatedAt: 1, fileSize: 1 } }
        )
        .toArray()
    : [];
  const productMap = new Map(products.map((p) => [String(p._id), p]));

  return orders.map((o) => ({
    id: String(o._id),
    orderNumber: o.orderNumber,
    subtotal: roundMoney(o.subtotal),
    discountAmount: roundMoney(o.discountAmount || 0),
    couponCode: o.couponCode || null,
    finalAmount: roundMoney(o.finalAmount),
    currency: o.currency || "USD",
    paymentGateway: o.paymentGateway || "stripe",
    paymentRef: o.paymentRef || "",
    orderStatus: o.orderStatus,
    paymentStatus: o.paymentStatus,
    createdAt: o.createdAt,
    items: (o.items || []).map((item) => {
      const live = productMap.get(item.productId);
      const latestVersion = live?.version || item.purchasedVersion || "1.0.0";
      const hasUpdate =
        o.paymentStatus === "paid" &&
        Boolean(item.purchasedVersion && live?.version && item.purchasedVersion !== live.version);
      const latestNote = live?.updateHistory?.[live.updateHistory.length - 1]?.note || "";
      return {
        ...item,
        latestVersion,
        hasUpdate,
        latestUpdateNote: hasUpdate ? latestNote : "",
        fileSize: live?.fileSize || "",
      };
    }),
  }));
}

export async function listSellerSales(sellerId, query) {
  const { page, limit, skip } = parsePagination(query, { defaultLimit: 12, maxLimit: 50 });
  const pipeline = [
    { $match: { paymentStatus: "paid", "items.sellerId": String(sellerId) } },
    { $unwind: "$items" },
    { $match: { "items.sellerId": String(sellerId) } },
    { $sort: { createdAt: -1 } },
    {
      $facet: {
        rows: [
          { $skip: skip },
          { $limit: limit },
          {
            $project: {
              _id: 0,
              orderId: { $toString: "$_id" },
              orderNumber: 1,
              purchaseDate: "$createdAt",
              buyerName: 1,
              productId: "$items.productId",
              productTitle: "$items.title",
              quantity: "$items.quantity",
              grossSale: "$items.grossAmount",
              commission: "$items.commissionAmount",
              netEarnings: "$items.netAmount",
            },
          },
        ],
        total: [{ $count: "count" }],
        totals: [
          {
            $group: {
              _id: null,
              totalGross: { $sum: "$items.grossAmount" },
              totalCommission: { $sum: "$items.commissionAmount" },
              totalNet: { $sum: "$items.netAmount" },
              totalUnits: { $sum: "$items.quantity" },
            },
          },
        ],
      },
    },
  ];

  const [res] = await getCollection(COLLECTIONS.ORDERS).aggregate(pipeline).toArray();
  const total = res?.total?.[0]?.count || 0;
  const agg = res?.totals?.[0] || { totalGross: 0, totalCommission: 0, totalNet: 0, totalUnits: 0 };

  return {
    items: (res?.rows || []).map((r) => ({
      ...r,
      grossSale: roundMoney(r.grossSale),
      commission: roundMoney(r.commission),
      netEarnings: roundMoney(r.netEarnings),
    })),
    summary: {
      totalGross: roundMoney(agg.totalGross),
      totalCommission: roundMoney(agg.totalCommission),
      totalNet: roundMoney(agg.totalNet),
      totalUnits: agg.totalUnits,
      commissionRate: 10,
      netRate: 90,
    },
    meta: buildPaginationMeta({ total, page, limit }),
  };
}

export async function listAdminOrders(query) {
  const orders = getCollection(COLLECTIONS.ORDERS);
  const { page, limit, skip } = parsePagination(query, { defaultLimit: 12, maxLimit: 50 });

  const filter = {};
  if (query.status && query.status !== "all") filter.orderStatus = String(query.status);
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
      items: o.items || [],
      subtotal: roundMoney(o.subtotal),
      discountAmount: roundMoney(o.discountAmount || 0),
      couponCode: o.couponCode || null,
      finalAmount: roundMoney(o.finalAmount),
      currency: o.currency || "USD",
      paymentGateway: o.paymentGateway || "stripe",
      paymentRef: o.paymentRef || "",
      orderStatus: o.orderStatus,
      paymentStatus: o.paymentStatus,
      createdAt: o.createdAt,
    })),
    meta: buildPaginationMeta({ total, page, limit }),
  };
}
