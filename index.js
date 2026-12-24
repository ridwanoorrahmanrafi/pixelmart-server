import { createApp } from "./src/app.js";
import { initAuth } from "./src/config/auth.js";
import { closeDB, connectDB } from "./src/config/db.js";
import { env } from "./src/config/env.js";
import { ensurePrivateStorageDir } from "./src/utils/uploadPath.js";

let initPromise = null;
let appInstance = null;

async function ensureReady() {
  if (appInstance) return appInstance;
  if (!initPromise) {
    initPromise = (async () => {
      ensurePrivateStorageDir();
      await connectDB();
      initAuth();
      appInstance = createApp();
      return appInstance;
    })().catch((err) => {
      // Clear cached rejected promise so subsequent requests can retry cleanly
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

// Export serverless-compatible handler for Vercel / cloud runtimes
export default async function handler(req, res) {
  // Fast liveness response that works even before DB cold-start completes
  if (req.url === "/api/ping") {
    return res.status(200).json({
      success: true,
      service: "PixelMart API",
      env: {
        hasMongoUri: Boolean(env.MONGODB_URI),
        hasBetterAuthSecret: Boolean(process.env.BETTER_AUTH_SECRET),
        hasBetterAuthApiKey: Boolean(process.env.BETTER_AUTH_API_KEY),
        hasGeminiKey: Boolean(env.GEMINI_API_KEY),
        hasSslCommerz: Boolean(env.SSLCOMMERZ_STORE_ID && env.SSLCOMMERZ_STORE_PASSWORD),
        clientUrl: env.CLIENT_URL,
        betterAuthUrl: env.BETTER_AUTH_URL,
        isVercel: Boolean(process.env.VERCEL),
      },
    });
  }

  try {
    const app = await ensureReady();
    return app(req, res);
  } catch (err) {
    console.error("[PixelMart API] Initialization error:", err?.message || err);
    return res.status(500).json({
      success: false,
      code: "SERVER_INIT_ERROR",
      message: !env.MONGODB_URI
        ? "MONGODB_URI is missing in Vercel Environment Variables."
        : "Server failed to initialize database or auth services.",
      detail: env.IS_PROD ? undefined : err?.message,
    });
  }
}

// Start standard HTTP listener when run directly (`node index.js` / `npm run dev` / Render / Railway)
const isDirectRun = !process.env.VERCEL;
if (isDirectRun) {
  ensureReady()
    .then((app) => {
      const server = app.listen(env.PORT, () => {
        console.log(`[PixelMart API] Listening on http://localhost:${env.PORT} (${env.NODE_ENV})`);
      });

      const shutdown = async (signal) => {
        console.log(`[PixelMart API] Received ${signal}, shutting down gracefully...`);
        server.close(async () => {
          await closeDB();
          process.exit(0);
        });
      };

      process.on("SIGINT", () => shutdown("SIGINT"));
      process.on("SIGTERM", () => shutdown("SIGTERM"));
    })
    .catch((err) => {
      console.error("[PixelMart API] Fatal startup error:", err);
      process.exit(1);
    });
}
