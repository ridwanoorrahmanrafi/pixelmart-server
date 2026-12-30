import { COLLECTIONS, getCollection } from "../../config/db.js";
import { roundMoney } from "../../utils/response.js";

function formatMonthLabel(year, month) {
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleString("en-US", {
    month: "short",
    year: "2-digit",
    timeZone: "UTC",
  });
}

function buildLast6MonthsScaffold() {
  const list = [];
  const now = new Date();
  for (let i = 5; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    list.push({
      key: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`,
      month: formatMonthLabel(d.getUTCFullYear(), d.getUTCMonth() + 1),
    });
  }
  return list;
}

export async function getBuyerOverview(buyerId) {
  const ordersCol = getCollection(COLLECTIONS.ORDERS);
  const reviewsCol = getCollection(COLLECTIONS.REVIEWS);
  const bId = String(buyerId);

  const [orderAgg, reviewCount, recentOrders, recentDownloads] = await Promise.all([
    ordersCol
      .aggregate([
        { $match: { buyerId: bId, paymentStatus: "paid" } },
        {
          $group: {
            _id: null,
            totalPurchases: { $sum: 1 },
            totalSpent: { $sum: "$finalAmount" },
            downloadableProducts: { $sum: { $size: "$items" } },
          },
        },
      ])
      .toArray(),
    reviewsCol.countDocuments({ buyerId: bId }),
    ordersCol
      .find({ buyerId: bId })
      .sort({ createdAt: -1 })
      .limit(5)
      .project({ orderNumber: 1, finalAmount: 1, paymentStatus: 1, orderStatus: 1, createdAt: 1, items: 1 })
      .toArray(),
    ordersCol
      .aggregate([
        { $match: { buyerId: bId, paymentStatus: "paid" } },
        { $unwind: "$items" },
        { $match: { "items.lastDownloadedAt": { $ne: null } } },
        { $sort: { "items.lastDownloadedAt": -1 } },
        { $limit: 5 },
        {
          $project: {
            _id: 0,
            productId: "$items.productId",
            title: "$items.title",
            slug: "$items.slug",
            thumbnailUrl: "$items.thumbnailUrl",
            fileType: "$items.fileType",
            lastDownloadedAt: "$items.lastDownloadedAt",
            downloadCount: "$items.downloadCount",
          },
        },
      ])
      .toArray(),
  ]);

  const stats = orderAgg[0] || { totalPurchases: 0, totalSpent: 0, downloadableProducts: 0 };
  return {
    stats: {
      totalPurchases: stats.totalPurchases,
      totalSpent: roundMoney(stats.totalSpent),
      downloadableProducts: stats.downloadableProducts,
      totalReviews: reviewCount,
    },
    recentPurchases: recentOrders.map((o) => ({
      id: String(o._id),
      orderNumber: o.orderNumber,
      finalAmount: roundMoney(o.finalAmount),
      paymentStatus: o.paymentStatus,
      orderStatus: o.orderStatus,
      itemCount: (o.items || []).length,
      firstProductTitle: o.items?.[0]?.title || "",
      createdAt: o.createdAt,
    })),
    recentDownloads,
  };
}

export async function getSellerOverview(sellerId) {
  const productsCol = getCollection(COLLECTIONS.PRODUCTS);
  const ordersCol = getCollection(COLLECTIONS.ORDERS);
  const sId = String(sellerId);

  const [statusAgg, ratingAgg, salesAgg, monthlyAgg, bestSellers] = await Promise.all([
    productsCol
      .aggregate([
        { $match: { sellerId: sId } },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ])
      .toArray(),
    productsCol
      .aggregate([
        { $match: { sellerId: sId, ratingCount: { $gt: 0 } } },
        { $group: { _id: null, avgRating: { $avg: "$ratingAvg" } } },
      ])
      .toArray(),
    ordersCol
      .aggregate([
        { $match: { paymentStatus: "paid", "items.sellerId": sId } },
        { $unwind: "$items" },
        { $match: { "items.sellerId": sId } },
        {
          $group: {
            _id: null,
            totalSales: { $sum: "$items.quantity" },
            grossSales: { $sum: "$items.grossAmount" },
            commission: { $sum: "$items.commissionAmount" },
            netEarnings: { $sum: "$items.netAmount" },
          },
        },
      ])
      .toArray(),
    ordersCol
      .aggregate([
        { $match: { paymentStatus: "paid", "items.sellerId": sId } },
        { $unwind: "$items" },
        { $match: { "items.sellerId": sId } },
        {
          $group: {
            _id: { year: { $year: "$createdAt" }, month: { $month: "$createdAt" } },
            sales: { $sum: "$items.quantity" },
            gross: { $sum: "$items.grossAmount" },
            earnings: { $sum: "$items.netAmount" },
          },
        },
        { $sort: { "_id.year": 1, "_id.month": 1 } },
      ])
      .toArray(),
    productsCol
      .find({ sellerId: sId, status: "approved" })
      .sort({ totalSales: -1, ratingAvg: -1 })
      .limit(5)
      .project({ title: 1, slug: 1, thumbnailUrl: 1, categoryName: 1, effectivePrice: 1, totalSales: 1, ratingAvg: 1 })
      .toArray(),
  ]);

  const counts = { total: 0, approved: 0, pending: 0, rejected: 0, archived: 0 };
  for (const row of statusAgg) {
    counts.total += row.count;
    if (counts[row._id] !== undefined) counts[row._id] = row.count;
  }

  const s = salesAgg[0] || { totalSales: 0, grossSales: 0, commission: 0, netEarnings: 0 };
  const scaffold = buildLast6MonthsScaffold();
  const monthlyMap = new Map(
    monthlyAgg.map((m) => [`${m._id.year}-${String(m._id.month).padStart(2, "0")}`, m])
  );

  return {
    stats: {
      totalProducts: counts.total,
      approvedProducts: counts.approved,
      pendingProducts: counts.pending,
      rejectedProducts: counts.rejected,
      totalSales: s.totalSales,
      grossSales: roundMoney(s.grossSales),
      commission: roundMoney(s.commission),
      estimatedEarnings: roundMoney(s.netEarnings),
      avgRating: roundMoney(ratingAgg[0]?.avgRating || 0),
    },
    monthlySeries: scaffold.map((slot) => {
      const m = monthlyMap.get(slot.key);
      return {
        month: slot.month,
        sales: m?.sales || 0,
        gross: roundMoney(m?.gross || 0),
        earnings: roundMoney(m?.earnings || 0),
      };
    }),
    bestSellingProducts: bestSellers.map((p) => ({
      id: String(p._id),
      title: p.title,
      slug: p.slug,
      thumbnailUrl: p.thumbnailUrl,
      categoryName: p.categoryName,
      price: roundMoney(p.effectivePrice),
      totalSales: p.totalSales || 0,
      ratingAvg: roundMoney(p.ratingAvg || 0),
    })),
  };
}

export async function getAdminOverview() {
  const usersCol = getCollection(COLLECTIONS.USERS);
  const productsCol = getCollection(COLLECTIONS.PRODUCTS);
  const ordersCol = getCollection(COLLECTIONS.ORDERS);

  const [roleAgg, prodStatusAgg, orderAgg, monthlySalesAgg, monthlyUsersAgg, categoryDistAgg] =
    await Promise.all([
      usersCol.aggregate([{ $group: { _id: "$role", count: { $sum: 1 } } }]).toArray(),
      productsCol.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]).toArray(),
      ordersCol
        .aggregate([
          {
            $group: {
              _id: null,
              totalOrders: { $sum: 1 },
              verifiedRevenue: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$finalAmount", 0] } },
            },
          },
        ])
        .toArray(),
      ordersCol
        .aggregate([
          { $match: { paymentStatus: "paid" } },
          {
            $group: {
              _id: { year: { $year: "$createdAt" }, month: { $month: "$createdAt" } },
              orders: { $sum: 1 },
              revenue: { $sum: "$finalAmount" },
            },
          },
          { $sort: { "_id.year": 1, "_id.month": 1 } },
        ])
        .toArray(),
      usersCol
        .aggregate([
          {
            $group: {
              _id: { year: { $year: "$createdAt" }, month: { $month: "$createdAt" } },
              registrations: { $sum: 1 },
            },
          },
          { $sort: { "_id.year": 1, "_id.month": 1 } },
        ])
        .toArray(),
      productsCol
        .aggregate([
          { $match: { status: "approved" } },
          { $group: { _id: "$categoryName", count: { $sum: 1 }, totalSales: { $sum: "$totalSales" } } },
          { $sort: { count: -1 } },
        ])
        .toArray(),
    ]);

  let totalUsers = 0;
  let totalSellers = 0;
  let totalBuyers = 0;
  for (const r of roleAgg) {
    totalUsers += r.count;
    if (r._id === "seller") totalSellers = r.count;
    if (r._id === "buyer") totalBuyers = r.count;
  }

  let totalProducts = 0;
  let pendingApprovals = 0;
  for (const p of prodStatusAgg) {
    totalProducts += p.count;
    if (p._id === "pending") pendingApprovals = p.count;
  }

  const pendingSellerApps = await usersCol.countDocuments({ "sellerProfile.applicationStatus": "pending" });
  const ord = orderAgg[0] || { totalOrders: 0, verifiedRevenue: 0 };

  const scaffold = buildLast6MonthsScaffold();
  const salesMap = new Map(monthlySalesAgg.map((m) => [`${m._id.year}-${String(m._id.month).padStart(2, "0")}`, m]));
  const userMap = new Map(monthlyUsersAgg.map((m) => [`${m._id.year}-${String(m._id.month).padStart(2, "0")}`, m]));

  return {
    stats: {
      totalUsers,
      totalSellers,
      totalBuyers,
      totalProducts,
      pendingApprovals,
      pendingSellerApps,
      totalOrders: ord.totalOrders,
      verifiedRevenue: roundMoney(ord.verifiedRevenue),
    },
    monthlyRevenue: scaffold.map((slot) => {
      const m = salesMap.get(slot.key);
      return { month: slot.month, orders: m?.orders || 0, revenue: roundMoney(m?.revenue || 0) };
    }),
    monthlyRegistrations: scaffold.map((slot) => {
      const u = userMap.get(slot.key);
      return { month: slot.month, users: u?.registrations || 0 };
    }),
    categoryDistribution: categoryDistAgg.map((c) => ({
      category: c._id || "Other",
      count: c.count,
      totalSales: c.totalSales || 0,
    })),
  };
}
