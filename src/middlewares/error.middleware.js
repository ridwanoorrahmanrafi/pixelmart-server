import multer from "multer";
import { ZodError } from "zod";
import { AppError, sendError } from "../utils/response.js";
import { env } from "../config/env.js";

export function notFoundHandler(req, res) {
  return sendError(
    res,
    `API route not found: ${req.method} ${req.originalUrl}`,
    404,
    "ROUTE_NOT_FOUND"
  );
}

export function errorHandler(err, req, res, _next) {
  if (err instanceof AppError) {
    return sendError(res, err.message, err.statusCode, err.code, err.details);
  }

  if (err instanceof ZodError) {
    const details = err.issues.map((issue) => ({
      field: issue.path.join("."),
      message: issue.message,
    }));
    return sendError(res, details[0]?.message || "Validation failed.", 400, "VALIDATION_ERROR", details);
  }

  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      return sendError(res, `File exceeds maximum allowed size (${env.MAX_UPLOAD_MB} MB).`, 400, "FILE_TOO_LARGE");
    }
    return sendError(res, err.message || "File upload error.", 400, "UPLOAD_ERROR");
  }

  // Mongo duplicate key error
  if (err?.code === 11000) {
    const field = Object.keys(err.keyPattern || {})[0] || "field";
    return sendError(res, `Duplicate value for ${field}.`, 409, "DUPLICATE_KEY");
  }

  // Invalid JSON payload
  if (err?.type === "entity.parse.failed") {
    return sendError(res, "Malformed JSON request body.", 400, "INVALID_JSON");
  }

  // Invalid ObjectId
  if (err?.name === "BSONError") {
    return sendError(res, "Invalid identifier format.", 400, "INVALID_ID");
  }

  console.error("[Server Error]", req.method, req.originalUrl, err);
  const message = env.IS_PROD ? "An unexpected server error occurred." : err?.message || "Internal server error";
  return sendError(res, message, err?.statusCode || 500, "INTERNAL_ERROR");
}
