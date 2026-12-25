import dotenv from "dotenv";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_ROOT = path.resolve(__dirname, "../..");

dotenv.config({ path: path.join(SERVER_ROOT, ".env") });

function parseList(value, fallback = []) {
  if (!value) return fallback;
  return value
    .split(",")
    .map((item) => item.trim().replace(/\/$/, ""))
    .filter(Boolean);
}

function normalizeUrl(value) {
  return String(value || "").trim().replace(/\/$/, "");
}

const isVercel = Boolean(process.env.VERCEL);
const vercelSelfUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL
  ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
  : process.env.VERCEL_URL
    ? `https://${process.env.VERCEL_URL}`
    : "";

const rawClientUrl = normalizeUrl(process.env.CLIENT_URL);
const clientUrl =
  isVercel && (!rawClientUrl || rawClientUrl.includes("localhost"))
    ? "https://pixelmart-client-inky.vercel.app"
    : rawClientUrl || "http://localhost:3000";

const rawApiUrl = normalizeUrl(process.env.API_PUBLIC_URL);
const apiPublicUrl =
  isVercel && (!rawApiUrl || rawApiUrl.includes("localhost"))
    ? vercelSelfUrl || "https://pixelmart-server-pearl.vercel.app"
    : rawApiUrl || `http://localhost:${Number(process.env.PORT) || 5000}`;

export const env = {
  SERVER_ROOT,
  NODE_ENV: process.env.NODE_ENV || (isVercel ? "production" : "development"),
  IS_PROD: process.env.NODE_ENV === "production" || isVercel,
  IS_VERCEL: isVercel,
  PORT: Number(process.env.PORT) || 5000,

  MONGODB_URI: process.env.MONGODB_URI || "",
  MONGODB_DB_NAME: process.env.MONGODB_DB_NAME || "pixelmart",

  CLIENT_URL: clientUrl,
  API_PUBLIC_URL: apiPublicUrl,
  TRUSTED_ORIGINS: Array.from(
    new Set([
      clientUrl,
      apiPublicUrl,
      "https://pixelmart-client-inky.vercel.app",
      "https://pixelmart-server-pearl.vercel.app",
      ...(vercelSelfUrl ? [vercelSelfUrl] : []),
      ...parseList(process.env.TRUSTED_ORIGINS),
    ])
  ),

  // Firebase Admin SDK (supports full service account JSON, split env vars, or projectId-only token verification)
  FIREBASE_PROJECT_ID: process.env.FIREBASE_PROJECT_ID || "",
  FIREBASE_CLIENT_EMAIL: process.env.FIREBASE_CLIENT_EMAIL || "",
  FIREBASE_PRIVATE_KEY: process.env.FIREBASE_PRIVATE_KEY || "",
  FIREBASE_SERVICE_ACCOUNT_KEY: process.env.FIREBASE_SERVICE_ACCOUNT_KEY || "",

  // Stripe Sandbox / Test Mode
  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY || "",
  STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET || "",

  // Google Gemini AI
  GEMINI_API_KEY: process.env.GEMINI_API_KEY || "",
  GEMINI_MODEL: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",

  PRIVATE_STORAGE_DIR: process.env.PRIVATE_STORAGE_DIR
    ? path.resolve(SERVER_ROOT, process.env.PRIVATE_STORAGE_DIR)
    : isVercel
      ? path.join(os.tmpdir(), "pixelmart-private")
      : path.resolve(SERVER_ROOT, "./storage/private"),
  MAX_UPLOAD_MB: Number(process.env.MAX_UPLOAD_MB) > 0 ? Number(process.env.MAX_UPLOAD_MB) : 50,

  SEED_ADMIN_EMAIL: process.env.SEED_ADMIN_EMAIL || "admin@pixelmart.dev",
  SEED_ADMIN_PASSWORD: process.env.SEED_ADMIN_PASSWORD || "Admin@123456",
  SEED_SELLER_PASSWORD: process.env.SEED_SELLER_PASSWORD || "Seller@123456",
  SEED_BUYER_PASSWORD: process.env.SEED_BUYER_PASSWORD || "Buyer@123456",
};
