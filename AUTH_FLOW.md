# Firebase Authentication & Express Verification Flow

This document explains how PixelMart secures Express 5 API routes using **Firebase Authentication** (`firebase` client SDK + `firebase-admin` server verification) and MongoDB RBAC middleware.

## Architecture Overview

1. **Client Authentication** (`client/src/lib/firebase.ts`)
   - Users register/login via Firebase email/password or Google Sign-In (`signInWithPopup`).
   - Password strength (1 uppercase, 1 lowercase, >= 6 characters) is validated on the client prior to calling `createUserWithEmailAndPassword`.
   - Email verification and forgot password are omitted per assignment instructions.
   - `AppProviders` subscribes to `onAuthStateChanged` and waits until Firebase resolves before making any redirect decision (preventing reload redirects to `/login` on private routes).

2. **Profile Sync & Role Protection** (`POST /api/users/sync`)
   - Immediately after login/signup, the client retrieves a fresh Firebase ID token (`user.getIdToken()`) and sends `Authorization: Bearer <idToken>` to `POST /api/users/sync`.
   - Express verifies the token cryptographically via `firebase-admin` (`verifyIdToken`).
   - New users are created in MongoDB `users` with `role: "buyer"` and `status: "active"` strictly server-side (any client-sent role/status is ignored).
   - Unlinked pre-seeded accounts match by email once and bind `firebaseUid` permanently while preserving their seeded role.

3. **Express Verification Middleware** (`server/src/middlewares/auth.middleware.js`)
   - `verifyToken`:
     1. Extracts `Authorization: Bearer <firebase-id-token>`.
     2. Calls `firebaseAdmin.auth().verifyIdToken(idToken)` to validate RS256 signature, issuer, audience (`projectId`), and expiration against Google's public certificates.
     3. Expired/revoked tokens return `401 TOKEN_EXPIRED` / `401 TOKEN_REVOKED`; missing/invalid tokens return `401 UNAUTHORIZED` / `401 INVALID_TOKEN`.
     4. Always loads the **authoritative live user document** from MongoDB `users` (`role`, `status`, `sellerProfile`) — never trusting client-supplied IDs or roles.
     5. Blocked accounts (`status === "blocked"`) immediately receive `403 ACCOUNT_BLOCKED`.
   - `verifyAdmin`: requires `req.user.role === "admin"`, else `403 ADMIN_REQUIRED`.
   - `verifySeller`: requires `req.user.role === "seller"`, else `403 SELLER_REQUIRED`.
   - `verifyBuyer`: requires `req.user.role === "buyer"`, else `403 BUYER_ONLY`.
