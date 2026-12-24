# Better Auth & Express JWT Verification Flow

This document explains how PixelMart secures Express 5 API routes using **Better Auth** (MongoDB Adapter + JWT plugin) and role-based middleware (Challenge 4).

## Architecture Overview

1. **Auth Engine on Express** (`src/config/auth.js`)
   - Better Auth is mounted directly at `/api/auth/*splat` inside Express **before** `express.json()` so raw request streams remain intact.
   - Uses `mongodbAdapter(db, { client })` with `user.modelName = "users"` so Better Auth users share the exact 6-collection MongoDB schema (`users`, `categories`, `products`, `orders`, `payments`, `reviews`).
   - Internal Better Auth collections (`session`, `account`, `verification`, `jwks`) are managed automatically by Better Auth.
   - Role (`buyer` default) and account status (`active` default) are configured with `input: false` and enforced in `databaseHooks.user.create.before` so neither email signup nor Google OAuth can ever escalate privileges.
   - Password strength (1 uppercase, 1 lowercase, >= 6 characters) is enforced in Better Auth's `hooks.before` middleware.

2. **First-Party Cookie Proxy + Signed JWT**
   - The Next.js frontend proxies `/api/auth/*` via `next.config.ts` rewrites to Express, keeping session cookies first-party across reloads on production domains.
   - Additionally, Better Auth's `jwt()` plugin exposes `/api/auth/token` (issues EdDSA-signed JWTs valid for 7 days) and `/api/auth/jwks` (public verification keys stored in MongoDB `jwks`).
   - The frontend API helper attaches `Authorization: Bearer <jwt>` when available alongside `credentials: "include"`.

3. **Express Verification Middleware** (`src/middlewares/auth.middleware.js`)
   - `verifyToken`:
     1. Checks `Authorization: Bearer <token>` and cryptographically verifies signature, `issuer`, `audience`, and expiration using `jose` (`jwtVerify` + `createLocalJWKSet` loaded from MongoDB `jwks`).
     2. Falls back to Better Auth's `auth.api.getSession({ headers: fromNodeHeaders(req.headers) })` when authenticating via session cookie.
     3. Expired tokens return `401 TOKEN_EXPIRED`; missing or invalid tokens return `401 UNAUTHORIZED` / `401 INVALID_TOKEN`.
     4. Always fetches the **authoritative live user document** from MongoDB `users` (`role`, `status`, `sellerProfile`) — never trusting client-supplied IDs or stale claims.
     5. If `user.status === "blocked"`, immediately rejects with `403 ACCOUNT_BLOCKED`, revoking all authenticated actions (purchases, uploads, downloads, reviews, dashboards).
   - `verifyAdmin`: requires `req.user.role === "admin"`, else `403 ADMIN_REQUIRED`.
   - `verifySeller`: requires `req.user.role === "seller"` (assigned only after Admin approval), else `403 SELLER_REQUIRED`.
   - `verifyBuyer`: requires `req.user.role === "buyer"` (only Buyers can purchase/checkout/review), else `403 BUYER_ONLY`.
