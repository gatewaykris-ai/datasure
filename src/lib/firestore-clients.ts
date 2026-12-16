"use client";

import {
  addDoc,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";
import { getFirestoreDb, isFirebaseConfigured } from "./firebase";

const CLIENTS_COLLECTION = "clients";
const CLIENT_PROFILES_COLLECTION = "clientProfiles";

export interface SavedClient {
  id: string;
  userId: string;
  name: string;
  ga4PropertyId: string;
  gscSiteUrl: string;
  brandRegex?: string;
  sheetTabName?: string;
  clientEmails?: string[];
  createdAt: string;
  isDemo?: boolean;
}

export interface ClientProfileConfig {
  uid: string;
  name: string;
  ga4PropertyId: string;
  gscSiteUrl: string;
  brandRegex?: string;
  sheetTabName?: string;
  updatedAt: string;
}

/**
 * Loads all saved clients belonging to the signed-in user from Firestore
 * (`clients` collection filtered by `userId`), sorted newest-first client-side
 * so no composite Firestore index is required.
 */
export async function fetchUserClients(
  userId: string
): Promise<{ clients: SavedClient[]; error: string | null }> {
  if (!isFirebaseConfigured() || !userId) {
    return { clients: [], error: null };
  }

  try {
    const db = getFirestoreDb();
    const q = query(
      collection(db, CLIENTS_COLLECTION),
      where("userId", "==", userId)
    );
    const snapshot = await getDocs(q);

    const clients: SavedClient[] = snapshot.docs.map((item) => {
      const data = item.data() as Omit<SavedClient, "id">;
      const trimmedBrandRegex =
        typeof data.brandRegex === "string" ? data.brandRegex.trim() : "";
      const trimmedSheetTabName =
        typeof data.sheetTabName === "string" ? data.sheetTabName.trim() : "";
      const clientEmails = Array.isArray(data.clientEmails)
        ? data.clientEmails
            .filter((email): email is string => typeof email === "string")
            .map((email) => email.trim().toLowerCase())
            .filter(Boolean)
        : [];
      return {
        id: item.id,
        userId: data.userId ?? userId,
        name: data.name ?? "Untitled Client",
        ga4PropertyId: data.ga4PropertyId ?? "",
        gscSiteUrl: data.gscSiteUrl ?? "",
        ...(trimmedBrandRegex ? { brandRegex: trimmedBrandRegex } : {}),
        ...(trimmedSheetTabName ? { sheetTabName: trimmedSheetTabName } : {}),
        ...(clientEmails.length > 0 ? { clientEmails } : {}),
        createdAt: data.createdAt ?? "",
      };
    });

    clients.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { clients, error: null };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to load saved clients from Firestore.";
    return { clients: [], error: message };
  }
}

export async function saveClientToFirestore(input: {
  userId: string;
  name: string;
  ga4PropertyId: string;
  gscSiteUrl: string;
  brandRegex?: string;
  sheetTabName?: string;
  clientEmails?: string[];
}): Promise<{ client: SavedClient | null; error: string | null }> {
  if (!isFirebaseConfigured()) {
    return { client: null, error: "Firebase is not configured." };
  }

  try {
    const db = getFirestoreDb();
    const createdAt = new Date().toISOString();
    const trimmedBrandRegex = input.brandRegex?.trim() ?? "";
    const trimmedSheetTabName = input.sheetTabName?.trim() ?? "";
    const normalizedEmails = Array.from(
      new Set(
        (input.clientEmails ?? [])
          .map((email) => email.trim().toLowerCase())
          .filter(Boolean)
      )
    );
    const payload = {
      userId: input.userId,
      name: input.name.trim(),
      ga4PropertyId: input.ga4PropertyId.trim(),
      gscSiteUrl: input.gscSiteUrl.trim(),
      ...(trimmedBrandRegex ? { brandRegex: trimmedBrandRegex } : {}),
      ...(trimmedSheetTabName ? { sheetTabName: trimmedSheetTabName } : {}),
      ...(normalizedEmails.length > 0 ? { clientEmails: normalizedEmails } : {}),
      createdAt,
    };

    const ref = await addDoc(collection(db, CLIENTS_COLLECTION), payload);
    return {
      client: {
        id: ref.id,
        ...payload,
      },
      error: null,
    };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to save client to Firestore.";
    return { client: null, error: message };
  }
}

export async function updateClientInFirestore(
  clientId: string,
  input: {
    userId: string;
    name: string;
    ga4PropertyId: string;
    gscSiteUrl: string;
    brandRegex?: string;
    sheetTabName?: string;
    clientEmails?: string[];
    createdAt?: string;
  }
): Promise<{ client: SavedClient | null; error: string | null }> {
  if (!isFirebaseConfigured() || !clientId) {
    return { client: null, error: "Firebase is not configured." };
  }

  try {
    const db = getFirestoreDb();
    const trimmedBrandRegex = input.brandRegex?.trim() ?? "";
    const trimmedSheetTabName = input.sheetTabName?.trim() ?? "";
    const normalizedEmails = Array.from(
      new Set(
        (input.clientEmails ?? [])
          .map((email) => email.trim().toLowerCase())
          .filter(Boolean)
      )
    );

    await updateDoc(doc(db, CLIENTS_COLLECTION, clientId), {
      name: input.name.trim(),
      ga4PropertyId: input.ga4PropertyId.trim(),
      gscSiteUrl: input.gscSiteUrl.trim(),
      brandRegex: trimmedBrandRegex || deleteField(),
      sheetTabName: trimmedSheetTabName || deleteField(),
      clientEmails: normalizedEmails.length > 0 ? normalizedEmails : deleteField(),
    });

    return {
      client: {
        id: clientId,
        userId: input.userId,
        name: input.name.trim(),
        ga4PropertyId: input.ga4PropertyId.trim(),
        gscSiteUrl: input.gscSiteUrl.trim(),
        ...(trimmedBrandRegex ? { brandRegex: trimmedBrandRegex } : {}),
        ...(trimmedSheetTabName ? { sheetTabName: trimmedSheetTabName } : {}),
        ...(normalizedEmails.length > 0 ? { clientEmails: normalizedEmails } : {}),
        createdAt: input.createdAt ?? new Date().toISOString(),
      },
      error: null,
    };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to update client in Firestore.";
    return { client: null, error: message };
  }
}

export async function deleteClientFromFirestore(
  clientId: string
): Promise<{ ok: boolean; error: string | null }> {
  if (!isFirebaseConfigured()) {
    return { ok: false, error: "Firebase is not configured." };
  }

  try {
    const db = getFirestoreDb();
    await deleteDoc(doc(db, CLIENTS_COLLECTION, clientId));
    return { ok: true, error: null };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to delete client from Firestore.";
    return { ok: false, error: message };
  }
}

/**
 * Finds an agency-assigned client record matching a signed-in client's email
 * (`clients` collection where `clientEmails` array-contains lowercase email).
 */
export async function findAssignedClientByEmail(
  email: string
): Promise<{ client: SavedClient | null; error: string | null }> {
  const cleanEmail = email.trim().toLowerCase();
  if (!isFirebaseConfigured() || !cleanEmail) {
    return { client: null, error: null };
  }

  try {
    const db = getFirestoreDb();
    const q = query(
      collection(db, CLIENTS_COLLECTION),
      where("clientEmails", "array-contains", cleanEmail),
      limit(1)
    );
    const snapshot = await getDocs(q);
    const match = snapshot.docs[0];
    if (!match) {
      return { client: null, error: null };
    }

    const data = match.data() as Omit<SavedClient, "id">;
    const trimmedBrandRegex =
      typeof data.brandRegex === "string" ? data.brandRegex.trim() : "";
    const trimmedSheetTabName =
      typeof data.sheetTabName === "string" ? data.sheetTabName.trim() : "";

    return {
      client: {
        id: match.id,
        userId: data.userId ?? "",
        name: data.name ?? "Client Report",
        ga4PropertyId: data.ga4PropertyId ?? "",
        gscSiteUrl: data.gscSiteUrl ?? "",
        ...(trimmedBrandRegex ? { brandRegex: trimmedBrandRegex } : {}),
        ...(trimmedSheetTabName ? { sheetTabName: trimmedSheetTabName } : {}),
        createdAt: data.createdAt ?? "",
      },
      error: null,
    };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to look up assigned client record.";
    return { client: null, error: message };
  }
}

/**
 * Loads a self-setup client profile from `clientProfiles/{uid}`.
 */
export async function fetchClientProfile(
  uid: string
): Promise<{ profile: ClientProfileConfig | null; error: string | null }> {
  if (!isFirebaseConfigured() || !uid) {
    return { profile: null, error: null };
  }

  try {
    const db = getFirestoreDb();
    const snapshot = await getDoc(doc(db, CLIENT_PROFILES_COLLECTION, uid));
    if (!snapshot.exists()) {
      return { profile: null, error: null };
    }
    const data = snapshot.data() as Partial<ClientProfileConfig>;
    return {
      profile: {
        uid,
        name: data.name ?? "My Website",
        ga4PropertyId: data.ga4PropertyId ?? "",
        gscSiteUrl: data.gscSiteUrl ?? "",
        ...(data.brandRegex?.trim() ? { brandRegex: data.brandRegex.trim() } : {}),
        ...(data.sheetTabName?.trim() ? { sheetTabName: data.sheetTabName.trim() } : {}),
        updatedAt: data.updatedAt ?? "",
      },
      error: null,
    };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to load client profile from Firestore.";
    return { profile: null, error: message };
  }
}

/**
 * Saves or updates a self-setup client profile at `clientProfiles/{uid}`.
 */
export async function saveClientProfile(
  uid: string,
  input: {
    name: string;
    ga4PropertyId: string;
    gscSiteUrl: string;
    brandRegex?: string;
    sheetTabName?: string;
  }
): Promise<{ profile: ClientProfileConfig | null; error: string | null }> {
  if (!isFirebaseConfigured() || !uid) {
    return { profile: null, error: "Firebase is not configured." };
  }

  try {
    const db = getFirestoreDb();
    const updatedAt = new Date().toISOString();
    const cleanBrandRegex = input.brandRegex?.trim() ?? "";
    const cleanSheetTabName = input.sheetTabName?.trim() ?? "";
    const payload = {
      uid,
      name: input.name.trim(),
      ga4PropertyId: input.ga4PropertyId.trim(),
      gscSiteUrl: input.gscSiteUrl.trim(),
      ...(cleanBrandRegex ? { brandRegex: cleanBrandRegex } : {}),
      ...(cleanSheetTabName ? { sheetTabName: cleanSheetTabName } : {}),
      updatedAt,
    };

    await setDoc(doc(db, CLIENT_PROFILES_COLLECTION, uid), payload);
    return { profile: payload, error: null };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to save client profile to Firestore.";
    return { profile: null, error: message };
  }
}
