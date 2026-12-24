import { betterAuth } from "better-auth";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { jwt } from "better-auth/plugins";
import { dash } from "@better-auth/infra";
import { env } from "./env.js";
import { getClient, getDB } from "./db.js";
import { validatePasswordStrength } from "../utils/password.js";
import { AppError } from "../utils/response.js";

let authInstance = null;

export function initAuth() {
  if (authInstance) return authInstance;

  const db = getDB();
  const client = getClient();

  const socialProviders = {};
  if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
    socialProviders.google = {
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
    };
  }

  authInstance = betterAuth({
    appName: "PixelMart",
    baseURL: env.BETTER_AUTH_URL,
    basePath: "/api/auth",
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: env.TRUSTED_ORIGINS,
    database: mongodbAdapter(db, {
      client,
    }),

    // Store Better Auth users directly inside our core `users` collection
    // to preserve the exact 6-collection application schema.
    user: {
      modelName: "users",
      additionalFields: {
        role: {
          type: "string",
          required: false,
          defaultValue: "buyer",
          input: false, // Prevents clients from self-assigning admin/seller on signup
        },
        status: {
          type: "string",
          required: false,
          defaultValue: "active",
          input: false,
        },
        phone: {
          type: "string",
          required: false,
          defaultValue: "",
          input: true,
        },
        bio: {
          type: "string",
          required: false,
          defaultValue: "",
          input: true,
        },
      },
    },

    // Email verification & forgot password intentionally disabled per assignment requirements.
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: false,
      minPasswordLength: 6,
      maxPasswordLength: 128,
      autoSignIn: true,
    },

    socialProviders,

    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      updateAge: 60 * 60 * 24, // refresh daily
    },

    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === "/sign-up/email") {
          const password = ctx.body?.password;
          const policyError = validatePasswordStrength(password);
          if (policyError) {
            throw new APIError("BAD_REQUEST", { message: policyError });
          }
          // Explicitly strip any client-injected privilege fields
          if (ctx.body && typeof ctx.body === "object") {
            delete ctx.body.role;
            delete ctx.body.status;
            delete ctx.body.sellerProfile;
            delete ctx.body.coupons;
          }
        }
      }),
    },

    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            return {
              data: {
                ...user,
                role: "buyer",
                status: "active",
                phone: typeof user.phone === "string" ? user.phone.trim() : "",
                bio: typeof user.bio === "string" ? user.bio.trim() : "",
                wishlist: [],
                sellerProfile: {
                  storeName: "",
                  storeDescription: "",
                  contactEmail: "",
                  contactPhone: "",
                  portfolioUrl: "",
                  applicationStatus: "none",
                  rejectionReason: "",
                  submittedAt: null,
                  reviewedAt: null,
                  verificationStatus: "none",
                  verificationNote: "",
                  verifiedAt: null,
                },
              },
            };
          },
        },
      },
    },

    advanced: {
      useSecureCookies: env.IS_PROD,
      defaultCookieAttributes: {
        sameSite: env.IS_PROD ? "none" : "lax",
        secure: env.IS_PROD,
        httpOnly: true,
      },
    },

    plugins: [
      jwt({
        jwks: {
          keyPairConfig: {
            alg: "EdDSA",
            crv: "Ed25519",
          },
        },
        jwt: {
          issuer: env.BETTER_AUTH_URL,
          audience: env.CLIENT_URL,
          expirationTime: "7d",
          definePayload: ({ user }) => ({
            sub: user.id,
            email: user.email,
            name: user.name,
            role: user.role || "buyer",
            status: user.status || "active",
          }),
        },
      }),
      dash(),
    ],
  });

  console.log(
    `[BetterAuth] Initialized (Google OAuth: ${socialProviders.google ? "enabled" : "disabled"})`
  );
  return authInstance;
}

export function getAuth() {
  if (!authInstance) {
    throw new AppError("Auth service not initialized.", 500, "AUTH_NOT_READY");
  }
  return authInstance;
}
