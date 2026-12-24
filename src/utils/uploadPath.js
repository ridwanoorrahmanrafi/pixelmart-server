import fs from "node:fs";
import path from "node:path";
import { env } from "../config/env.js";
import { AppError } from "./response.js";

export function ensurePrivateStorageDir() {
  try {
    fs.mkdirSync(env.PRIVATE_STORAGE_DIR, { recursive: true });
  } catch (err) {
    // Do not crash cold starts on read-only serverless filesystems
    console.warn("[Storage] Could not create private storage dir:", err?.message || err);
  }
}

export function resolvePrivateFilePath(storageKey) {
  if (!storageKey || typeof storageKey !== "string") {
    throw new AppError("Invalid file storage key.", 400, "INVALID_STORAGE_KEY");
  }

  // Strictly prevent path traversal attacks
  const baseName = path.basename(storageKey);
  if (baseName !== storageKey || storageKey.includes("..") || storageKey.includes("/") || storageKey.includes("\\")) {
    throw new AppError("Forbidden file path.", 400, "INVALID_STORAGE_KEY");
  }

  const rootDir = path.resolve(env.PRIVATE_STORAGE_DIR);
  const resolved = path.resolve(rootDir, baseName);

  if (!resolved.startsWith(rootDir + path.sep)) {
    throw new AppError("Forbidden file path.", 403, "FORBIDDEN_FILE_PATH");
  }

  return resolved;
}

export function formatFileSize(bytes) {
  const num = Number(bytes) || 0;
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / (1024 * 1024)).toFixed(2)} MB`;
}
