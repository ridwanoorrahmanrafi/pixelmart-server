import { getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { env } from "./env.js";
import { AppError } from "../utils/response.js";

let initialized = false;

export function initFirebaseAdmin() {
  if (initialized || getApps().length > 0) {
    initialized = true;
    return getApps()[0] || null;
  }

  if (env.FIREBASE_PROJECT_ID) {
    // Cryptographic RS256 ID token verification via Google public certificates (no service account key required)
    const app = initializeApp({
      projectId: env.FIREBASE_PROJECT_ID,
    });
    initialized = true;
    console.log(`[FirebaseAdmin] Initialized (project: ${env.FIREBASE_PROJECT_ID})`);
    return app;
  }

  console.warn("[FirebaseAdmin] Not configured. Set FIREBASE_PROJECT_ID in server/.env or Vercel.");
  return null;
}

export function isFirebaseReady() {
  return getApps().length > 0;
}

export function getFirebaseAuth() {
  if (!isFirebaseReady()) initFirebaseAdmin();
  if (!isFirebaseReady()) {
    throw new AppError(
      "Firebase Admin is not configured on the server. Add FIREBASE_PROJECT_ID in server/.env or Vercel.",
      503,
      "FIREBASE_NOT_CONFIGURED"
    );
  }
  return getAuth();
}
