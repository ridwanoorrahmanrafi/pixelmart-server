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
    })();
  }
  return initPromise;
}

// Export serverless-compatible handler for Vercel / cloud runtimes
export default async function handler(req, res) {
  const app = await ensureReady();
  return app(req, res);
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
