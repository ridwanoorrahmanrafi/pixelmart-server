import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { env } from "./env.js";
import { AppError } from "../utils/response.js";

let initialized = false;
let hasServiceAccount = false;

function parseServiceAccountFromEnv() {
  if (env.FIREBASE_SERVICE_ACCOUNT_KEY) {
    const raw = env.FIREBASE_SERVICE_ACCOUNT_KEY.trim();
    const jsonStr = raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
    const parsed = JSON.parse(jsonStr);
    if (parsed.private_key) {
      parsed.private_key = String(parsed.private_key).replace(/\\n/g, "\n");
    }
    return parsed;
  }

  if (env.FIREBASE_PROJECT_ID && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY) {
    return {
      projectId: env.FIREBASE_PROJECT_ID,
      clientEmail: env.FIREBASE_CLIENT_EMAIL,
      privateKey: env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
    };
  }

  return null;
}

export function initFirebaseAdmin() {
  if (initialized || getApps().length > 0) {
    initialized = true;
    return getApps()[0] || null;
  }

  const serviceAccount = parseServiceAccountFromEnv();

  if (serviceAccount) {
    const app = initializeApp({
      credential: cert(serviceAccount),
    });
    hasServiceAccount = true;
    initialized = true;
    console.log("[FirebaseAdmin] Initialized with service account credentials");
    return app;
  }

  if (env.FIREBASE_PROJECT_ID) {
    // Project-ID-only mode supports cryptographic RS256 ID token verification via Google public keys
    const app = initializeApp({
      projectId: env.FIREBASE_PROJECT_ID,
    });
    hasServiceAccount = false;
    initialized = true;
    console.log(`[FirebaseAdmin] Initialized in token-verify mode (project: ${env.FIREBASE_PROJECT_ID})`);
    return app;
  }

  console.warn(
    "[FirebaseAdmin] Not configured yet. Set FIREBASE_PROJECT_ID (and optional service account vars) in server/.env or Vercel."
  );
  return null;
}

export function isFirebaseReady() {
  return getApps().length > 0;
}

export function hasFirebaseServiceAccount() {
  return hasServiceAccount;
}

export function getFirebaseAuth() {
  if (!isFirebaseReady()) {
    initFirebaseAdmin();
  }
  if (!isFirebaseReady()) {
    throw new AppError(
      "Firebase Admin is not configured on the server yet. Add FIREBASE_PROJECT_ID (and service account credentials) in server/.env or Vercel.",
      503,
      "FIREBASE_NOT_CONFIGURED"
    );
  }
  return getAuth();
}
