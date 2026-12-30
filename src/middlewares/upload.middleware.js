import crypto from "node:crypto";
import path from "node:path";
import multer from "multer";
import { env } from "../config/env.js";
import { AppError } from "../utils/response.js";
import { ensurePrivateStorageDir } from "../utils/uploadPath.js";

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
    cb(null, `pm-${crypto.randomUUID()}${safeExt}`);
  },
});

function fileFilter(_req, file, cb) {
  const ext = path.extname(file.originalname || "").toLowerCase();
  if (!ALLOWED_DIGITAL_EXTENSIONS[ext]) {
    return cb(
      new AppError(
        `Unsupported file type "${ext || "unknown"}". Allowed: ${Object.values(ALLOWED_DIGITAL_EXTENSIONS).join(", ")}.`,
        400,
        "UNSUPPORTED_FILE_TYPE"
      )
    );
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
