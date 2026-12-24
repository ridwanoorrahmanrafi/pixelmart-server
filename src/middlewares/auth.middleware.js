import { fromNodeHeaders } from "better-auth/node";
import { createLocalJWKSet, jwtVerify } from "jose";
import { ObjectId } from "mongodb";
import { getAuth } from "../config/auth.js";
import { COLLECTIONS, getCollection, getDB } from "../config/db.js";
import { env } from "../config/env.js";
import { AppError, sendError } from "../utils/response.js";
import { sanitizeUserPublic } from "../utils/validate.js";

let cachedJwks = null;
let cachedJwksAt = 0;
const JWKS_TTL_MS = 60_000;

async function getLocalJWKS() {
  const now = Date.now();
  if (cachedJwks && now - cachedJwksAt < JWKS_TTL_MS) {
    return cachedJwks;
  }

  const rows = await getDB().collection("jwks").find({}).toArray();
  const keys = rows
    .map((doc) => {
      try {
        const parsed = typeof doc.publicKey === "string" ? JSON.parse(doc.publicKey) : doc.publicKey;
        return parsed ? { ...parsed, kid: parsed.kid || String(doc.id || doc._id) } : null;
      } catch {
        return null;
      }
    })
    .filter(Boolean);

  if (keys.length === 0) {
    return null;
  }

  cachedJwks = createLocalJWKSet({ keys });
  cachedJwksAt = now;
  return cachedJwks;
}

async function fetchAuthoritativeUser(userId) {
  if (!userId) return null;
  const users = getCollection(COLLECTIONS.USERS);
  const idStr = String(userId);
  const query = ObjectId.isValid(idStr)
    ? { $or: [{ _id: new ObjectId(idStr) }, { id: idStr }] }
    : { id: idStr };
  return users.findOne(query);
}

function extractBearerToken(req) {
  const header = req.headers.authorization || req.headers.Authorization;
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return null;
  const token = header.slice(7).trim();
  return token || null;
}

async function resolveFromJwt(token) {
  const jwks = await getLocalJWKS();
  if (!jwks) {
    throw new AppError("Token verification keys not available.", 401, "INVALID_TOKEN");
  }
  try {
    const { payload } = await jwtVerify(token, jwks, {
      issuer: env.BETTER_AUTH_URL,
      audience: env.CLIENT_URL,
    });
    return payload.sub || null;
  } catch (err) {
    if (err?.code === "ERR_JWT_EXPIRED") {
      throw new AppError("Session token has expired. Please sign in again.", 401, "TOKEN_EXPIRED");
    }
    throw new AppError("Invalid authentication token.", 401, "INVALID_TOKEN");
  }
}

async function resolveFromSession(req) {
  const auth = getAuth();
  const session = await auth.api.getSession({
    headers: fromNodeHeaders(req.headers),
  });
  return session?.user?.id || null;
}

async function authenticateRequest(req) {
  const bearer = extractBearerToken(req);
  let userId = null;
  let authMethod = null;

  if (bearer) {
    try {
      userId = await resolveFromJwt(bearer);
      authMethod = "jwt";
    } catch (jwtErr) {
      // Fallback to active session cookie only when JWT key set rotated/not ready,
      // never silently bypass expired tokens if no valid cookie exists.
      if (jwtErr.code === "TOKEN_EXPIRED") throw jwtErr;
      userId = await resolveFromSession(req);
      if (!userId) throw jwtErr;
      authMethod = "session";
    }
  } else {
    userId = await resolveFromSession(req);
    authMethod = userId ? "session" : null;
  }

  if (!userId) {
    return null;
  }

  // Always load fresh authoritative role & status from MongoDB — never trust client/stale claims.
  const dbUser = await fetchAuthoritativeUser(userId);
  if (!dbUser) {
    throw new AppError("Account not found.", 401, "USER_NOT_FOUND");
  }

  return { user: sanitizeUserPublic(dbUser), authMethod };
}

export async function verifyToken(req, res, next) {
  try {
    const resolved = await authenticateRequest(req);
    if (!resolved) {
      return sendError(res, "Authentication required. Please log in.", 401, "UNAUTHORIZED");
    }
    if (resolved.user.status === "blocked") {
      return sendError(
        res,
        "Your account has been blocked by an administrator. Contact support for assistance.",
        403,
        "ACCOUNT_BLOCKED"
      );
    }
    req.user = resolved.user;
    req.authMethod = resolved.authMethod;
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
    const resolved = await authenticateRequest(req);
    if (resolved && resolved.user.status !== "blocked") {
      req.user = resolved.user;
      req.authMethod = resolved.authMethod;
    } else {
      req.user = null;
      req.authMethod = null;
    }
  } catch {
    req.user = null;
    req.authMethod = null;
  }
  return next();
}

export function verifyAdmin(req, res, next) {
  if (!req.user) {
    return sendError(res, "Authentication required.", 401, "UNAUTHORIZED");
  }
  if (req.user.role !== "admin") {
    return sendError(res, "Admin access required.", 403, "ADMIN_REQUIRED");
  }
  return next();
}

export function verifySeller(req, res, next) {
  if (!req.user) {
    return sendError(res, "Authentication required.", 401, "UNAUTHORIZED");
  }
  if (req.user.role !== "seller") {
    return sendError(res, "Approved Seller access required.", 403, "SELLER_REQUIRED");
  }
  return next();
}

export function verifyBuyer(req, res, next) {
  if (!req.user) {
    return sendError(res, "Authentication required.", 401, "UNAUTHORIZED");
  }
  if (req.user.role !== "buyer") {
    return sendError(res, "Only Buyer accounts can perform purchases.", 403, "BUYER_ONLY");
  }
  return next();
}

export function requireRoles(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return sendError(res, "Authentication required.", 401, "UNAUTHORIZED");
    }
    if (!allowedRoles.includes(req.user.role)) {
      return sendError(res, "You do not have permission to access this resource.", 403, "FORBIDDEN");
    }
    return next();
  };
}
