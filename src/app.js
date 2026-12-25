import cors from "cors";
import express from "express";
import helmet from "helmet";
import { toNodeHandler } from "better-auth/node";
import { getAuth } from "./config/auth.js";
import { env } from "./config/env.js";
import { errorHandler, notFoundHandler } from "./middlewares/error.middleware.js";

import aiRoutes from "./modules/ai/ai.routes.js";
import analyticsRoutes from "./modules/analytics/analytics.routes.js";
import categoriesRoutes from "./modules/categories/categories.routes.js";
import couponsRoutes from "./modules/coupons/coupons.routes.js";
import ordersRoutes from "./modules/orders/orders.routes.js";
import paymentsRoutes from "./modules/payments/payments.routes.js";
import productsRoutes from "./modules/products/products.routes.js";
import reviewsRoutes from "./modules/reviews/reviews.routes.js";
import usersRoutes from "./modules/users/users.routes.js";

export function createApp() {
  const app = express();

  app.set("trust proxy", 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: "cross-origin" },
    })
  );

  const allowedOrigins = new Set(env.TRUSTED_ORIGINS);
  app.use(
    cors({
      origin(origin, callback) {
        // Allow server-to-server calls (Stripe webhooks, curl, SSR health checks)
        if (!origin) return callback(null, true);
        const normalized = origin.replace(/\/$/, "");
        if (allowedOrigins.has(normalized)) {
          return callback(null, true);
        }
        return callback(null, false);
      },
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With"],
    })
  );

  // IMPORTANT: Mount Better Auth BEFORE express.json() so request stream is preserved.
  // Express 5 uses /*splat syntax instead of /*.
  app.all("/api/auth/*splat", (req, res) => {
    const auth = getAuth();
    return toNodeHandler(auth)(req, res);
  });

  // Body parsers for application routes.
  // Skip JSON parsing on Stripe webhook so signature verification receives the raw buffer.
  const jsonParser = express.json({ limit: "2mb" });
  app.use((req, res, next) => {
    if (req.path === "/api/payments/stripe/webhook") return next();
    return jsonParser(req, res, next);
  });
  app.use(express.urlencoded({ extended: true, limit: "2mb" }));

  // Root & health endpoints (production uptime / CORS / 404 check)
  app.get("/", (_req, res) => {
    res.json({
      success: true,
      service: "PixelMart API",
      version: "1.0.0",
      status: "healthy",
    });
  });

  app.get("/api/health", (_req, res) => {
    res.json({
      success: true,
      status: "ok",
      timestamp: new Date().toISOString(),
      features: {
        googleOAuth: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
        aiRecommendations: Boolean(env.GEMINI_API_KEY),
        stripe: Boolean(env.STRIPE_SECRET_KEY),
      },
    });
  });

  // Modular API routes
  app.use("/api/categories", categoriesRoutes);
  app.use("/api/products", productsRoutes);
  app.use("/api/users", usersRoutes);
  app.use("/api/orders", ordersRoutes);
  app.use("/api/payments", paymentsRoutes);
  app.use("/api/reviews", reviewsRoutes);
  app.use("/api/coupons", couponsRoutes);
  app.use("/api/analytics", analyticsRoutes);
  app.use("/api/ai", aiRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
