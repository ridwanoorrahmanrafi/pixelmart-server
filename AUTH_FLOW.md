# Firebase Authentication & Express Verification Flow

PixelMart verifies every protected Express 5 request using **Firebase Authentication** (`firebase` client SDK + `firebase-admin` v13 server verification) backed by MongoDB RBAC.

## Flow

1. **Client Sign-In / Sign-Up (`client/src/lib/firebase.ts`)**
   - Supports Email/Password and Google Sign-In (`signInWithPopup` with automatic `signInWithRedirect` fallback when `window.open` is stripped or popups are blocked).
   - No email verification or forgot password flow (per assignment guidelines).
   - `AppProviders` waits for `onAuthStateChanged` before redirecting so hard reloads on private routes never bounce to `/login`.

2. **Profile Sync (`POST /api/users/sync`)**
   - Immediately after login/signup, the client sends `Authorization: Bearer <firebaseIdToken>` to `POST /api/users/sync`.
   - New accounts strictly receive `role: "buyer"` and `status: "active"` server-side.
   - Pre-seeded unlinked accounts bind `firebaseUid` once by email while preserving their seeded role.

3. **Express Middleware (`server/src/middlewares/auth.middleware.js`)**
   - `verifyToken`: verifies the RS256 ID token via `firebase-admin`, maps expired/revoked/missing tokens to `401`, loads the live MongoDB user document, and rejects blocked accounts with `403 ACCOUNT_BLOCKED`.
   - `verifyAdmin` / `verifySeller` / `verifyBuyer`: enforce role-specific authorization strictly from MongoDB.
   - Resource ownership checks prevent Buyers from accessing others' orders/reviews/downloads and Sellers from modifying/reviewing others' products.
