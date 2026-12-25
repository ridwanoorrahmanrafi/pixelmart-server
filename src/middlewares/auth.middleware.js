import { getFirebaseAuth } from "../config/firebase.js";
import { COLLECTIONS, getCollection } from "../config/db.js";
import { AppError, sendError } from "../utils/response.js";
import { sanitizeUserPublic } from "../utils/validate.js";

function extractBearerToken(req) {
  const header = req.headers.authorization || req.headers.Authorization;
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return null;
  const token = header.slice(7).trim();
  return token || null;
}

async function verifyFirebaseIdToken(req) {
  const idToken = extractBearerToken(req);
  if (!idToken) return null;

  const firebaseAuth = getFirebaseAuth();
  try {
    // Verifies RS256 signature, issuer, audience (projectId), and expiry against Google public certs
    return await firebaseAuth.verifyIdToken(idToken);
  } catch (err) {
    if (err?.code === "auth/id-token-expired") {
      throw new AppError("Session token has expired. Please sign in again.", 401, "TOKEN_EXPIRED");
    }
    if (err?.code === "auth/id-token-revoked") {
      throw new AppError("Session has been revoked. Please sign in again.", 401, "TOKEN_REVOKED");
    }
    throw new AppError("Invalid Firebase authentication token.", 401, "INVALID_TOKEN");
  }
}

async function findAuthoritativeUser(decoded) {
  const users = getCollection(COLLECTIONS.USERS);
  const uid = decoded.uid;
  const email = decoded.email ? String(decoded.email).toLowerCase() : null;

  // Match strictly by immutable firebaseUid first, then fallback to unlinked seeded account by email
  let doc = await users.findOne({ firebaseUid: uid });
  if (!doc && email) {
    doc = await users.findOne({
      email,
      $or: [{ firebaseUid: { $exists: false } }, { firebaseUid: null }, { firebaseUid: "" }],
    });
    if (doc) {
      await users.updateOne(
        { _id: doc._id },
        { $set: { firebaseUid: uid, updatedAt: new Date() } }
      );
      doc = { ...doc, firebaseUid: uid };
    }
  }

  return doc;
}

/**
 * Verifies the Firebase ID token ONLY (used on POST /api/users/sync right after signup/login,
 * before the MongoDB user profile document necessarily exists).
 */
export async function verifyFirebaseTokenOnly(req, res, next) {
  try {
    const decoded = await verifyFirebaseIdToken(req);
    if (!decoded) {
      return sendError(res, "Authentication required. Missing Firebase ID token.", 401, "UNAUTHORIZED");
    }
    req.firebaseUser = decoded;
    return next();
  } catch (err) {
    if (err instanceof AppError) {
      return sendError(res, err.message, err.statusCode, err.code);
    }
    console.error("[verifyFirebaseTokenOnly Error]", err?.message || err);
    return sendError(res, "Authentication verification failed.", 401, "AUTH_ERROR");
  }
}

/**
 * Primary auth middleware for protected Express routes.
 * Loads authoritative role & status from MongoDB — never trusts client-provided user IDs or roles.
 */
export async function verifyToken(req, res, next) {
  try {
    const decoded = await verifyFirebaseIdToken(req);
    if (!decoded) {
      return sendError(res, "Authentication required. Please log in.", 401, "UNAUTHORIZED");
    }

    const dbUser = await findAuthoritativeUser(decoded);
    if (!dbUser) {
      return sendError(
        res,
        "Account profile not synced yet. Please refresh or sign in again.",
        401,
        "USER_NOT_SYNCED"
      );
    }

    const user = sanitizeUserPublic(dbUser);
    if (user.status === "blocked") {
      return sendError(
        res,
        "Your account has been blocked by an administrator. Contact support for assistance.",
        403,
        "ACCOUNT_BLOCKED"
      );
    }

    req.user = user;
    req.firebaseUser = decoded;
    req.authMethod = "firebase";
    return next();
  } catch (err) {
    if (err instanceof AppError) {
      return sendError(res, err.message, err.statusCode, err.code);
    }
    console.error("[verifyToken Error]", err?.message || err);
    return sendError(res, "Authentication verification failed.", 401, "AUTH_ERROR");
  }
}

export async function optionalAuth(req, _res, next) {
  try {
    const decoded = await verifyFirebaseIdToken(req);
    if (!decoded) {
      req.user = null;
      return next();
    }
    const dbUser = await findAuthoritativeUser(decoded);
    if (dbUser && dbUser.status !== "blocked") {
      req.user = sanitizeUserPublic(dbUser);
      req.firebaseUser = decoded;
    } else {
      req.user = null;
    }
  } catch {
    req.user = null;
  }
  return next();
}

export function verifyAdmin(req, res, next) {
  if (!req.user) return sendError(res, "Authentication required.", 401, "UNAUTHORIZED");
  if (req.user.role !== "admin") return sendError(res, "Admin access required.", 403, "ADMIN_REQUIRED");
  return next();
}

export function verifySeller(req, res, next) {
  if (!req.user) return sendError(res, "Authentication required.", 401, "UNAUTHORIZED");
  if (req.user.role !== "seller") return sendError(res, "Approved Seller access required.", 403, "SELLER_REQUIRED");
  return next();
}

export function verifyBuyer(req, res, next) {
  if (!req.user) return sendError(res, "Authentication required.", 401, "UNAUTHORIZED");
  if (req.user.role !== "buyer") {
    return sendError(res, "Only Buyer accounts can perform purchases.", 403, "BUYER_ONLY");
  }
  return next();
}

export function requireRoles(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) return sendError(res, "Authentication required.", 401, "UNAUTHORIZED");
    if (!allowedRoles.includes(req.user.role)) {
      return sendError(res, "You do not have permission to access this resource.", 403, "FORBIDDEN");
    }
    return next();
  };
}
