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

const clientUrl = (process.env.CLIENT_URL || "http://localhost:3000").replace(/\/$/, "");
const betterAuthUrl = (process.env.BETTER_AUTH_URL || `http://localhost:${process.env.PORT || 5000}`).replace(/\/$/, "");

export const env = {
  SERVER_ROOT,
  NODE_ENV: process.env.NODE_ENV || "development",
  IS_PROD: process.env.NODE_ENV === "production",
  PORT: Number(process.env.PORT) || 5000,

  MONGODB_URI: process.env.MONGODB_URI || "",
  MONGODB_DB_NAME: process.env.MONGODB_DB_NAME || "pixelmart",

  CLIENT_URL: clientUrl,
  TRUSTED_ORIGINS: Array.from(
    new Set([
      clientUrl,
      betterAuthUrl,
      ...parseList(process.env.TRUSTED_ORIGINS),
    ])
  ),

  BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET || "dev-only-change-me-in-production-pixelmart-secret-key",
  BETTER_AUTH_URL: betterAuthUrl,

  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID || "",
  GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET || "",

  SSLCOMMERZ_STORE_ID: process.env.SSLCOMMERZ_STORE_ID || "",
  SSLCOMMERZ_STORE_PASSWORD: process.env.SSLCOMMERZ_STORE_PASSWORD || "",
  SSLCOMMERZ_IS_LIVE: String(process.env.SSLCOMMERZ_IS_LIVE).toLowerCase() === "true",
  API_PUBLIC_URL: (process.env.API_PUBLIC_URL || betterAuthUrl).replace(/\/$/, ""),
  SSLCOMMERZ_BDT_RATE: Number(process.env.SSLCOMMERZ_BDT_RATE) > 0 ? Number(process.env.SSLCOMMERZ_BDT_RATE) : 120,

  GEMINI_API_KEY: process.env.GEMINI_API_KEY || "",
  GEMINI_MODEL: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",

  PRIVATE_STORAGE_DIR: process.env.PRIVATE_STORAGE_DIR
    ? path.resolve(SERVER_ROOT, process.env.PRIVATE_STORAGE_DIR)
    : process.env.VERCEL
      ? path.join(os.tmpdir(), "pixelmart-private")
      : path.resolve(SERVER_ROOT, "./storage/private"),
  MAX_UPLOAD_MB: Number(process.env.MAX_UPLOAD_MB) > 0 ? Number(process.env.MAX_UPLOAD_MB) : 50,

  SEED_ADMIN_EMAIL: process.env.SEED_ADMIN_EMAIL || "admin@pixelmart.dev",
  SEED_ADMIN_PASSWORD: process.env.SEED_ADMIN_PASSWORD || "Admin@123456",
  SEED_SELLER_PASSWORD: process.env.SEED_SELLER_PASSWORD || "Seller@123456",
  SEED_BUYER_PASSWORD: process.env.SEED_BUYER_PASSWORD || "Buyer@123456",
};
