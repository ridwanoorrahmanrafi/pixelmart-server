import { COLLECTIONS, getCollection } from "../../config/db.js";
import { roundMoney } from "../../utils/response.js";

function buildMonthSeries(rows, monthsBack = 6, fields = []) {
  const now = new Date();
  const map = new Map();
  for (const row of rows) {
    map.set(row._id, row);
  }

  const series = [];
  for (let i = monthsBack - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    const label = d.toLocaleString("en-US", { month: "short", year: "2-digit", timeZone: "UTC" });
    const row = map.get(key) || {};
    const entry = { month: key, label };
    for (const f of fields) {
      entry[f] = roundMoney(row[f] || 0);
    }
    series.push(entry);
  }
  return series;
}

export async function getBuyerOverview(buyerId) {
  const orders = getCollection(COLLECTIONS.ORDERS);
  const reviews = getCollection(COLLECTIONS.REVIEWS);
  const products = getCollection(COLLECTIONS.PRODUCTS);

  const buyerStr = String(buyerId);

  const [orderFacet, reviewCount, recentDownloads] = await Promise.all([
    orders
      .aggregate([
        { $match: { buyerId: buyerStr, paymentStatus: "paid" } },
        {
          $facet: {
            totals: [
              {
                $group: {
                  _id: null,
                  totalPurchases: { $sum: 1 },
                  totalSpent: { $sum: "$finalAmount" },
                  downloadableProducts: { $sum: { $size: "$items" } },
                },
              },
            ],
            recentOrders: [
              { $sort: { createdAt: -1 } },
              { $limit: 5 },
              {
                $project: {
                  orderNumber: 1,
                  items: 1,
                  finalAmount: 1,
                  orderStatus: 1,
                  paymentStatus: 1,
                  createdAt: 1,
                },
              },
            ],
          },
        },
      ])
      .toArray(),
    reviews.countDocuments({ buyerId: buyerStr }),
    orders
      .aggregate([
        { $match: { buyerId: buyerStr, paymentStatus: "paid" } },
        { $unwind: "$items" },
        { $sort: { "items.lastDownloadedAt": -1, createdAt: -1 } },
        { $limit: 5 },
        {
          $project: {
            _id: 0,
            orderNumber: 1,
            productId: "$items.productId",
            title: "$items.title",
            thumbnailUrl: "$items.thumbnailUrl",
            purchasedVersion: { $ifNull: ["$items.purchasedVersion", "1.0.0"] },
            lastDownloadedAt: "$items.lastDownloadedAt",
            downloadCount: { $ifNull: ["$items.downloadCount", 0] },
            purchasedAt: "$createdAt",
          },
        },
      ])
      .toArray(),
  ]);

  const totals = orderFacet[0]?.totals?.[0] || {
    totalPurchases: 0,
    totalSpent: 0,
    downloadableProducts: 0,
  };

  // Enrich recent downloads with latest product version for Optional 5 update notifications
  const productIds = [...new Set(recentDownloads.map((d) => d.productId).filter(Boolean))];
  let versionMap = new Map();
  if (productIds.length > 0) {
    const { ObjectId } = await import("mongodb");
    const validIds = productIds.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
    if (validIds.length > 0) {
      const prodDocs = await products
        .find({ _id: { $in: validIds } }, { projection: { version: 1, updateHistory: { $slice: -1 }, lastUpdatedAt: 1 } })
        .toArray();
      versionMap = new Map(prodDocs.map((p) => [String(p._id), p]));
    }
  }

  return {
    stats: {
      totalPurchases: totals.totalPurchases,
      totalSpent: roundMoney(totals.totalSpent),
      downloadableProducts: totals.downloadableProducts,
      totalReviews: reviewCount,
    },
    recentOrders: (orderFacet[0]?.recentOrders || []).map((o) => ({
      id: String(o._id),
      orderNumber: o.orderNumber,
      itemCount: o.items?.length || 0,
      firstItemTitle: o.items?.[0]?.title || "Digital Asset",
      finalAmount: roundMoney(o.finalAmount),
      orderStatus: o.orderStatus,
      paymentStatus: o.paymentStatus,
      createdAt: o.createdAt,
    })),
    recentDownloads: recentDownloads.map((d) => {
      const prod = versionMap.get(d.productId);
      const latestVersion = prod?.version || d.purchasedVersion || "1.0.0";
      const hasUpdate = latestVersion !== (d.purchasedVersion || "1.0.0");
      return {
        ...d,
        latestVersion,
        hasUpdate,
        latestUpdateNote: hasUpdate ? prod?.updateHistory?.[0]?.note || "New version available." : "",
      };
    }),
  };
}

export async function getSellerOverview(sellerId) {
  const products = getCollection(COLLECTIONS.PRODUCTS);
  const orders = getCollection(COLLECTIONS.ORDERS);
  const sellerStr = String(sellerId);

  const [productAgg, salesAgg, bestSelling] = await Promise.all([
    products
      .aggregate([
        { $match: { sellerId: sellerStr } },
        {
          $group: {
            _id: null,
            totalProducts: { $sum: 1 },
            approvedProducts: { $sum: { $cond: [{ $eq: ["$status", "approved"] }, 1, 0] } },
            pendingProducts: { $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] } },
            rejectedProducts: { $sum: { $cond: [{ $eq: ["$status", "rejected"] }, 1, 0] } },
            archivedProducts: { $sum: { $cond: [{ $eq: ["$status", "archived"] }, 1, 0] } },
            ratedProducts: { $sum: { $cond: [{ $gt: ["$ratingCount", 0] }, 1, 0] } },
            ratingSum: { $sum: { $cond: [{ $gt: ["$ratingCount", 0] }, "$ratingAvg", 0] } },
          },
        },
      ])
      .toArray(),
    orders
      .aggregate([
        { $match: { paymentStatus: "paid", "items.sellerId": sellerStr } },
        { $unwind: "$items" },
        { $match: { "items.sellerId": sellerStr } },
        {
          $facet: {
            totals: [
              {
                $group: {
                  _id: null,
                  totalSales: { $sum: "$items.quantity" },
                  grossRevenue: { $sum: "$items.grossAmount" },
                  commissionTotal: { $sum: "$items.commissionAmount" },
                  netEarnings: { $sum: "$items.netAmount" },
                },
              },
            ],
            monthly: [
              {
                $group: {
                  _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
                  sales: { $sum: "$items.quantity" },
                  gross: { $sum: "$items.grossAmount" },
                  net: { $sum: "$items.netAmount" },
                },
              },
              { $sort: { _id: 1 } },
            ],
          },
        },
      ])
      .toArray(),
    products
      .find(
        { sellerId: sellerStr, status: { $ne: "archived" } },
        { projection: { title: 1, categoryName: 1, thumbnailUrl: 1, price: 1, discountPrice: 1, totalSales: 1, ratingAvg: 1, status: 1 } }
      )
      .sort({ totalSales: -1, createdAt: -1 })
      .limit(5)
      .toArray(),
  ]);

  const pStats = productAgg[0] || {
    totalProducts: 0,
    approvedProducts: 0,
    pendingProducts: 0,
    rejectedProducts: 0,
    archivedProducts: 0,
    ratedProducts: 0,
    ratingSum: 0,
  };
  const sTotals = salesAgg[0]?.totals?.[0] || {
    totalSales: 0,
    grossRevenue: 0,
    commissionTotal: 0,
    netEarnings: 0,
  };

  return {
    stats: {
      totalProducts: pStats.totalProducts,
      approvedProducts: pStats.approvedProducts,
      pendingProducts: pStats.pendingProducts,
      rejectedProducts: pStats.rejectedProducts,
      archivedProducts: pStats.archivedProducts,
      totalSales: sTotals.totalSales,
      grossRevenue: roundMoney(sTotals.grossRevenue),
      commissionTotal: roundMoney(sTotals.commissionTotal),
      estimatedEarnings: roundMoney(sTotals.netEarnings),
      avgRating: pStats.ratedProducts > 0 ? roundMoney(pStats.ratingSum / pStats.ratedProducts) : 0,
    },
    monthlySeries: buildMonthSeries(salesAgg[0]?.monthly || [], 6, ["sales", "gross", "net"]),
    bestSellingProducts: bestSelling.map((p) => ({
      id: String(p._id),
      title: p.title,
      categoryName: p.categoryName,
      thumbnailUrl: p.thumbnailUrl,
      price: p.price,
      discountPrice: p.discountPrice,
      totalSales: p.totalSales || 0,
      ratingAvg: p.ratingAvg || 0,
      status: p.status,
    })),
  };
}

export async function getAdminOverview() {
  const users = getCollection(COLLECTIONS.USERS);
  const products = getCollection(COLLECTIONS.PRODUCTS);
  const orders = getCollection(COLLECTIONS.ORDERS);

  const [userFacet, productFacet, orderFacet] = await Promise.all([
    users
      .aggregate([
        {
          $facet: {
            byRole: [{ $group: { _id: "$role", count: { $sum: 1 } } }],
            pendingApps: [
              { $match: { "sellerProfile.applicationStatus": "pending" } },
              { $count: "count" },
            ],
            monthlyRegistrations: [
              {
                $group: {
                  _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
                  users: { $sum: 1 },
                },
              },
              { $sort: { _id: 1 } },
            ],
          },
        },
      ])
      .toArray(),
    products
      .aggregate([
        {
          $facet: {
            totals: [
              {
                $group: {
                  _id: null,
                  totalProducts: { $sum: 1 },
                  approvedProducts: { $sum: { $cond: [{ $eq: ["$status", "approved"] }, 1, 0] } },
                  pendingProducts: { $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] } },
                  rejectedProducts: { $sum: { $cond: [{ $eq: ["$status", "rejected"] }, 1, 0] } },
                },
              },
            ],
            byCategory: [
              { $match: { status: { $ne: "archived" } } },
              { $group: { _id: { $ifNull: ["$categoryName", "Uncategorized"] }, count: { $sum: 1 } } },
              { $sort: { count: -1 } },
            ],
          },
        },
      ])
      .toArray(),
    orders
      .aggregate([
        {
          $facet: {
            totals: [
              {
                $group: {
                  _id: null,
                  totalOrders: { $sum: 1 },
                  paidOrders: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, 1, 0] } },
                  verifiedRevenue: {
                    $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$finalAmount", 0] },
                  },
                },
              },
            ],
            monthlyRevenue: [
              { $match: { paymentStatus: "paid" } },
              {
                $group: {
                  _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
                  revenue: { $sum: "$finalAmount" },
                  orders: { $sum: 1 },
                },
              },
              { $sort: { _id: 1 } },
            ],
          },
        },
      ])
      .toArray(),
  ]);

  const roleMap = Object.fromEntries((userFacet[0]?.byRole || []).map((r) => [r._id, r.count]));
  const totalBuyers = roleMap.buyer || 0;
  const totalSellers = roleMap.seller || 0;
  const totalAdmins = roleMap.admin || 0;
  const totalUsers = totalBuyers + totalSellers + totalAdmins;

  const pTotals = productFacet[0]?.totals?.[0] || {
    totalProducts: 0,
    approvedProducts: 0,
    pendingProducts: 0,
    rejectedProducts: 0,
  };
  const oTotals = orderFacet[0]?.totals?.[0] || {
    totalOrders: 0,
    paidOrders: 0,
    verifiedRevenue: 0,
  };

  return {
    stats: {
      totalUsers,
      totalBuyers,
      totalSellers,
      totalAdmins,
      totalProducts: pTotals.totalProducts,
      approvedProducts: pTotals.approvedProducts,
      pendingApprovals: pTotals.pendingProducts + (userFacet[0]?.pendingApps?.[0]?.count || 0),
      pendingProducts: pTotals.pendingProducts,
      pendingSellerApps: userFacet[0]?.pendingApps?.[0]?.count || 0,
      totalOrders: oTotals.totalOrders,
      paidOrders: oTotals.paidOrders,
      verifiedGrossRevenue: roundMoney(oTotals.verifiedRevenue),
    },
    monthlyRevenue: buildMonthSeries(orderFacet[0]?.monthlyRevenue || [], 6, ["revenue", "orders"]),
    monthlyRegistrations: buildMonthSeries(userFacet[0]?.monthlyRegistrations || [], 6, ["users"]),
    categoryDistribution: (productFacet[0]?.byCategory || []).map((c) => ({
      name: c._id,
      value: c.count,
    })),
    roleBreakdown: [
      { role: "Buyers", count: totalBuyers },
      { role: "Sellers", count: totalSellers },
      { role: "Admins", count: totalAdmins },
    ],
  };
}
