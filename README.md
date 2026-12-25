# PixelMart Server — Digital Product Marketplace API

Express 5 modular backend powering **PixelMart**, a multi-vendor digital product marketplace with Better Auth (MongoDB Adapter + JWT), Stripe Checkout server-side payment verification, private digital asset storage, MongoDB aggregation analytics, and Google Gemini AI product recommendations.

## Live API & Links

- **Live Client URL:** https://pixelmart-client-inky.vercel.app
- **Live API URL:** https://pixelmart-server-pearl.vercel.app
- **Auth Verification Docs:** [AUTH_FLOW.md](./AUTH_FLOW.md)

## Tech Stack & npm Packages

| Package | Purpose |
| --- | --- |
| `express` | Express 5 REST API framework (`/*splat` wildcard routing) |
| `mongodb` | Official MongoDB Node driver (6 core collections + indexes + aggregation pipelines) |
| `better-auth` | Authentication engine with MongoDB Adapter, Google OAuth, and JWT/JWKS plugin |
| `jose` | Cryptographic JWT verification against Better Auth JWKS |
| `stripe` | Stripe Checkout Sessions initiation, server-side retrieval verification & webhooks |
| `@google/genai` | Official Google Gemini SDK for structured AI product recommendations |
| `multer` | Private disk file uploads with extension allowlist and size enforcement |
| `zod` | Schema validation helper support |
| `cors` | Explicit trusted-origin CORS with credential support |
| `helmet` | Security HTTP headers |
| `dotenv` | Environment variable management |

## Six Core Collections

1. `users` — Auth profile, RBAC role (`buyer` | `seller` | `admin`), `status` (`active` | `blocked`), `wishlist[]` (Optional 1), embedded `sellerProfile{}` (application + Optional 4 verification), and Admin-embedded `coupons[]` (Optional 3).
2. `categories` — Active marketplace categories.
3. `products` — Listings, prices, ratings, sales, private `storageKey`, `version` & `updateHistory[]` (Optional 5).
4. `orders` — Authoritative order totals, line items with 10% commission / 90% seller net earnings, and download tracking.
5. `payments` — Stripe Checkout transaction records and sanitized non-sensitive verification audit log.
6. `reviews` — Verified-buyer reviews (unique index per `productId` + `buyerId`).

## Setup & Local Run

```bash
cp .env.example .env
# Fill in MONGODB_URI, BETTER_AUTH_SECRET, STRIPE_SECRET_KEY, GEMINI_API_KEY, etc.
npm install
npm run seed   # Idempotent realistic seed + sample private downloadable files
npm run dev    # Starts on http://localhost:5000
```

## Security Highlights

- All secrets strictly via `.env` / Vercel Environment Variables (gitignored).
- Zero client-trusted prices, payment states, user IDs, or roles.
- Stripe payments verified server-side via `stripe.checkout.sessions.retrieve()` and signed webhooks with atomic double-processing guards.
- Digital product files stored privately outside public routes with path-traversal checks and ownership verification on `/api/products/:id/download`.
- Blocked users (`status: "blocked"`) immediately receive `403 ACCOUNT_BLOCKED` on all protected endpoints.
- Last active Admin cannot be blocked or demoted.
