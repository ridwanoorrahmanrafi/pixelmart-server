# PixelMart — Digital Product Marketplace (Server)

Express 5 modular REST API powering **PixelMart**, featuring Firebase Authentication verification (`firebase-admin` v13), MongoDB Atlas (exact 6 core collections + aggregation pipelines + indexes), Stripe Checkout Test Mode verification & webhooks, private digital file delivery, and Google Gemini AI product recommendations.

## Live URLs

- **Live Client:** https://pixelmart-client-inky.vercel.app
- **Live API:** https://pixelmart-server-pearl.vercel.app
- **Auth Verification Docs:** [AUTH_FLOW.md](./AUTH_FLOW.md)

## Tech Stack & Packages

| Package | Purpose |
| --- | --- |
| `express` | Express 5 REST API framework |
| `mongodb` | Official MongoDB driver (6 core collections, indexes, aggregations) |
| `firebase-admin` | RS256 ID token verification (Node >=18 compatible v13) |
| `stripe` | Stripe Checkout Sessions, server verification, and raw-body webhooks |
| `@google/genai` | Google Gemini SDK (`gemini-3.5-flash-lite`) for catalog-grounded recommendations |
| `multer` | Private disk uploads with extension allowlist & size limits |
| `zod` | Validation utilities |
| `cors`, `helmet`, `dotenv` | Origin security, HTTP headers, environment config |

## Six Core Collections

1. `users` — Firebase UID link, role (`buyer` | `seller` | `admin`), `status`, `wishlist[]` (Optional 1), `sellerProfile{}` (application + Optional 4 verification), and Admin-embedded `coupons[]` (Optional 3).
2. `categories` — Active marketplace categories.
3. `products` — Listings, pricing, ratings, private `storageKey`, `version` & `updateHistory[]` (Optional 5).
4. `orders` — Server-authoritative totals, 10% platform commission / 90% seller net earnings, download tracking.
5. `payments` — Stripe transaction records & non-sensitive verification audit log.
6. `reviews` — Verified-buyer reviews (unique `{ productId, buyerId }` index).

## Run Locally

```bash
cp .env.example .env
# Fill MONGODB_URI, FIREBASE_PROJECT_ID, STRIPE_SECRET_KEY, GEMINI_API_KEY
npm install
npm run seed   # Idempotent realistic seed + sample private assets
npm run dev    # http://localhost:5000
```
