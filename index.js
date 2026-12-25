import { createApp } from "./src/app.js";
import { closeDB, connectDB } from "./src/config/db.js";
import { env } from "./src/config/env.js";
import { hasFirebaseServiceAccount, initFirebaseAdmin, isFirebaseReady } from "./src/config/firebase.js";
import { ensurePrivateStorageDir } from "./src/utils/uploadPath.js";

let initPromise = null;
let appInstance = null;

async function ensureReady() {
  if (appInstance) return appInstance;
  if (!initPromise) {
    initPromise = (async () => {
      ensurePrivateStorageDir();
      await connectDB();
      initFirebaseAdmin();
      appInstance = createApp();
      return appInstance;
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

// Export serverless-compatible handler for Vercel / cloud runtimes
export default async function handler(req, res) {
  if (req.url === "/api/ping") {
    initFirebaseAdmin();
    return res.status(200).json({
      success: true,
      service: "PixelMart API",
      env: {
        hasMongoUri: Boolean(env.MONGODB_URI),
        hasFirebaseProjectId: Boolean(env.FIREBASE_PROJECT_ID),
        hasFirebaseAdminCert: hasFirebaseServiceAccount(),
        firebaseReady: isFirebaseReady(),
        hasGeminiKey: Boolean(env.GEMINI_API_KEY),
        hasStripeKey: Boolean(env.STRIPE_SECRET_KEY),
        hasStripeWebhookSecret: Boolean(env.STRIPE_WEBHOOK_SECRET),
        clientUrl: env.CLIENT_URL,
        apiPublicUrl: env.API_PUBLIC_URL,
        isVercel: env.IS_VERCEL,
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
        : "Server failed to initialize database or Firebase services.",
      detail: env.IS_PROD ? undefined : err?.message,
    });
  }
}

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
