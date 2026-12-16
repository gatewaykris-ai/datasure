"use client";

import { FirebaseApp, getApp, getApps, initializeApp } from "firebase/app";
import {
  Auth,
  GoogleAuthProvider,
  User,
  getAuth,
  signInWithPopup,
  signOut,
} from "firebase/auth";
import { Firestore, getFirestore } from "firebase/firestore";

/**
 * Required read-only OAuth scopes for Google Analytics 4 (Data API),
 * Google Search Console (Webmasters API), and Google Sheets (Master Metrics Sheet).
 */
export const GOOGLE_OAUTH_SCOPES = [
  "https://www.googleapis.com/auth/analytics.readonly",
  "https://www.googleapis.com/auth/webmasters.readonly",
  "https://www.googleapis.com/auth/spreadsheets.readonly",
] as const;

const TOKEN_STORAGE_KEY = "ai_sparks_google_access_token";

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY ?? "",
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN ?? "",
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ?? "",
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET ?? "",
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID ?? "",
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID ?? "",
};

/**
 * Checks whether the public Firebase environment variables have been filled in
 * (and are no longer left as placeholder strings).
 */
export function isFirebaseConfigured(): boolean {
  const requiredValues = [
    firebaseConfig.apiKey,
    firebaseConfig.authDomain,
    firebaseConfig.projectId,
    firebaseConfig.appId,
  ];

  return requiredValues.every(
    (value) =>
      value.trim().length > 0 && !value.trim().startsWith("your_")
  );
}

/**
 * Returns the singleton Firebase App instance, initializing it once if needed.
 */
export function getFirebaseApp(): FirebaseApp {
  if (!isFirebaseConfigured()) {
    throw new Error(
      "Firebase is not configured yet. Please add your NEXT_PUBLIC_FIREBASE_* keys to .env.local and restart the dev server."
    );
  }

  return getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
}

/**
 * Returns the singleton Firebase Auth instance.
 */
export function getFirebaseAuth(): Auth {
  return getAuth(getFirebaseApp());
}

/**
 * Returns the singleton Firestore database instance.
 */
export function getFirestoreDb(): Firestore {
  return getFirestore(getFirebaseApp());
}

export interface GoogleSignInResult {
  user: User;
  accessToken: string | null;
}

/**
 * Reads the cached Google OAuth access token from sessionStorage (browser only).
 */
export function getStoredGoogleAccessToken(): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  return window.sessionStorage.getItem(TOKEN_STORAGE_KEY);
}

/**
 * Saves or clears the Google OAuth access token in sessionStorage (browser only).
 */
export function setStoredGoogleAccessToken(token: string | null): void {
  if (typeof window === "undefined") {
    return;
  }
  if (token) {
    window.sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

/**
 * Opens a Google Sign-In popup requesting GA4 and Search Console read-only scopes,
 * then extracts and caches the Google OAuth access token for API verification.
 */
export async function signInWithGoogle(): Promise<GoogleSignInResult> {
  const auth = getFirebaseAuth();
  const provider = new GoogleAuthProvider();

  for (const scope of GOOGLE_OAUTH_SCOPES) {
    provider.addScope(scope);
  }

  provider.setCustomParameters({
    prompt: "select_account consent",
  });

  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const accessToken = credential?.accessToken ?? null;

  setStoredGoogleAccessToken(accessToken);

  return {
    user: result.user,
    accessToken,
  };
}

/**
 * Signs the user out of Firebase Auth and clears any cached Google OAuth token.
 */
export async function signOutFromGoogle(): Promise<void> {
  setStoredGoogleAccessToken(null);

  if (!isFirebaseConfigured()) {
    return;
  }

  const auth = getFirebaseAuth();
  await signOut(auth);
}
