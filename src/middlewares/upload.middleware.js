import crypto from "node:crypto";
import path from "node:path";
import multer from "multer";
import { env } from "../config/env.js";
import { ensurePrivateStorageDir } from "../utils/uploadPath.js";
import { AppError } from "../utils/response.js";

export const ALLOWED_DIGITAL_EXTENSIONS = Object.freeze({
  ".zip": "ZIP",
  ".rar": "RAR",
  ".7z": "7Z",
  ".pdf": "PDF",
  ".fig": "FIG",
  ".sketch": "SKETCH",
  ".xd": "XD",
  ".psd": "PSD",
  ".ai": "AI",
  ".svg": "SVG",
  ".eps": "EPS",
  ".png": "PNG",
  ".jpg": "JPG",
  ".pptx": "PPTX",
  ".key": "KEY",
  ".epub": "EPUB",
  ".blend": "BLEND",
  ".obj": "OBJ",
  ".glb": "GLB",
  ".json": "JSON",
  ".html": "HTML",
});

const storage = multer.diskStorage({
  destination(_req, _file, cb) {
    try {
      ensurePrivateStorageDir();
      cb(null, env.PRIVATE_STORAGE_DIR);
    } catch (err) {
      cb(err);
    }
  },
  filename(_req, file, cb) {
    const ext = path.extname(file.originalname || "").toLowerCase();
    const safeExt = ALLOWED_DIGITAL_EXTENSIONS[ext] ? ext : ".bin";
    const key = `pm-${crypto.randomUUID()}${safeExt}`;
    cb(null, key);
  },
});

function fileFilter(_req, file, cb) {
  const ext = path.extname(file.originalname || "").toLowerCase();
  if (!ALLOWED_DIGITAL_EXTENSIONS[ext]) {
    const allowed = Object.values(ALLOWED_DIGITAL_EXTENSIONS).join(", ");
    return cb(new AppError(`Unsupported file type "${ext || "unknown"}". Allowed: ${allowed}.`, 400, "UNSUPPORTED_FILE_TYPE"));
  }
  return cb(null, true);
}

export const uploadDigitalProductFile = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: env.MAX_UPLOAD_MB * 1024 * 1024,
    files: 1,
  },
});

export function inferFileTypeFromName(filename) {
  const ext = path.extname(filename || "").toLowerCase();
  return ALLOWED_DIGITAL_EXTENSIONS[ext] || "ZIP";
}
