import { MongoClient } from "mongodb";
import { env } from "./env.js";

/**
 * Exactly six core application collections:
 *   1. users       (auth fields + role, status, sellerProfile, wishlist, admin coupons)
 *   2. categories  (active marketplace categories)
 *   3. products    (digital asset listings, private storageKey, version updateHistory)
 *   4. orders      (orders + embedded line items with commission/net earnings & download metrics)
 *   5. payments    (SSLCommerz payment transactions + non-sensitive validation audit log)
 *   6. reviews     (verified-buyer reviews, unique per product + buyer)
 *
 * Better Auth manages its own internal auth collections (`session`, `account`, `verification`, `jwks`)
 * while sharing the `users` collection via `user.modelName = "users"`.
 */
export const COLLECTIONS = Object.freeze({
  USERS: "users",
  CATEGORIES: "categories",
  PRODUCTS: "products",
  ORDERS: "orders",
  PAYMENTS: "payments",
  REVIEWS: "reviews",
});

let client = null;
let db = null;
let indexesEnsured = false;

export async function connectDB() {
  if (db) return { client, db };

  if (!env.MONGODB_URI) {
    throw new Error("MONGODB_URI is not configured. Add it to server/.env before starting the server.");
  }

  client = new MongoClient(env.MONGODB_URI, {
    maxPoolSize: 20,
    serverSelectionTimeoutMS: 10000,
  });

  await client.connect();
  db = client.db(env.MONGODB_DB_NAME);

  if (!indexesEnsured) {
    try {
      await ensureIndexes(db);
    } catch (err) {
      console.warn("[MongoDB] Index sync warning:", err?.message || err);
    }
    indexesEnsured = true;
  }

  console.log(`[MongoDB] Connected to database "${env.MONGODB_DB_NAME}"`);
  return { client, db };
}

export function getDB() {
  if (!db) {
    throw new Error("Database not initialized. Call connectDB() first.");
  }
  return db;
}

export function getClient() {
  if (!client) {
    throw new Error("MongoClient not initialized. Call connectDB() first.");
  }
  return client;
}

export function getCollection(name) {
  return getDB().collection(name);
}

export async function ensureIndexes(database) {
  const users = database.collection(COLLECTIONS.USERS);
  const categories = database.collection(COLLECTIONS.CATEGORIES);
  const products = database.collection(COLLECTIONS.PRODUCTS);
  const orders = database.collection(COLLECTIONS.ORDERS);
  const payments = database.collection(COLLECTIONS.PAYMENTS);
  const reviews = database.collection(COLLECTIONS.REVIEWS);

  await Promise.all([
    // users indexes
    users.createIndex({ email: 1 }, { unique: true, name: "uniq_users_email" }),
    users.createIndex({ role: 1, status: 1 }, { name: "idx_users_role_status" }),
    users.createIndex({ "sellerProfile.applicationStatus": 1 }, { sparse: true, name: "idx_users_seller_app_status" }),
    users.createIndex({ "sellerProfile.verificationStatus": 1 }, { sparse: true, name: "idx_users_seller_verify_status" }),
    users.createIndex({ "coupons.code": 1 }, { sparse: true, name: "idx_users_coupons_code" }),
    users.createIndex({ createdAt: -1 }, { name: "idx_users_created_at" }),

    // categories indexes
    categories.createIndex({ slug: 1 }, { unique: true, name: "uniq_categories_slug" }),
    categories.createIndex({ isActive: 1, order: 1 }, { name: "idx_categories_active_order" }),

    // products indexes (Challenge 3: search, filtering, sorting, seller dashboard)
    products.createIndex({ slug: 1 }, { unique: true, name: "uniq_products_slug" }),
    products.createIndex(
      {
        title: "text",
        shortDescription: "text",
        fullDescription: "text",
        tags: "text",
        software: "text",
        sellerName: "text",
        categoryName: "text",
      },
      {
        weights: {
          title: 10,
          tags: 6,
          software: 5,
          categoryName: 4,
          sellerName: 3,
          shortDescription: 3,
          fullDescription: 1,
        },
        name: "txt_products_search",
      }
    ),
    products.createIndex({ status: 1, categoryId: 1, effectivePrice: 1 }, { name: "idx_products_status_cat_price" }),
    products.createIndex({ status: 1, totalSales: -1 }, { name: "idx_products_status_sales" }),
    products.createIndex({ status: 1, createdAt: -1 }, { name: "idx_products_status_created" }),
    products.createIndex({ status: 1, ratingAvg: -1 }, { name: "idx_products_status_rating" }),
    products.createIndex({ status: 1, fileType: 1 }, { name: "idx_products_status_filetype" }),
    products.createIndex({ status: 1, isFeatured: -1, totalSales: -1 }, { name: "idx_products_featured" }),
    products.createIndex({ sellerId: 1, status: 1, createdAt: -1 }, { name: "idx_products_seller_status" }),

    // orders indexes
    orders.createIndex({ orderNumber: 1 }, { unique: true, name: "uniq_orders_number" }),
    orders.createIndex({ buyerId: 1, createdAt: -1 }, { name: "idx_orders_buyer_created" }),
    orders.createIndex({ orderStatus: 1, createdAt: -1 }, { name: "idx_orders_status_created" }),
    orders.createIndex({ paymentStatus: 1, createdAt: -1 }, { name: "idx_orders_pay_status_created" }),
    orders.createIndex({ "items.sellerId": 1, paymentStatus: 1, createdAt: -1 }, { name: "idx_orders_seller_sales" }),
    orders.createIndex({ "items.productId": 1, buyerId: 1, paymentStatus: 1 }, { name: "idx_orders_buyer_product" }),
    orders.createIndex({ buyerEmail: 1 }, { name: "idx_orders_buyer_email" }),

    // payments indexes
    payments.createIndex({ transactionId: 1 }, { unique: true, name: "uniq_payments_tran_id" }),
    payments.createIndex({ orderId: 1 }, { name: "idx_payments_order_id" }),
    payments.createIndex({ status: 1, createdAt: -1 }, { name: "idx_payments_status_created" }),
    payments.createIndex({ buyerId: 1, createdAt: -1 }, { name: "idx_payments_buyer_created" }),

    // reviews indexes (enforce 1 review per buyer per product at DB level)
    reviews.createIndex({ productId: 1, buyerId: 1 }, { unique: true, name: "uniq_reviews_product_buyer" }),
    reviews.createIndex({ productId: 1, createdAt: -1 }, { name: "idx_reviews_product_created" }),
    reviews.createIndex({ sellerId: 1, rating: 1, createdAt: -1 }, { name: "idx_reviews_seller_rating" }),
    reviews.createIndex({ buyerId: 1, createdAt: -1 }, { name: "idx_reviews_buyer_created" }),
  ]);

  console.log("[MongoDB] Indexes ensured across 6 core collections");
}

export async function closeDB() {
  if (client) {
    await client.close();
    client = null;
    db = null;
    indexesEnsured = false;
  }
}
