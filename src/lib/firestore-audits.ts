"use client";

import {
  addDoc,
  collection,
  getDocs,
  query,
  where,
} from "firebase/firestore";
import { AuditReport, AuditedClaim } from "./audit-engine";
import { getFirestoreDb, isFirebaseConfigured } from "./firebase";

const COLLECTION_NAME = "qbr_audits";

export interface SavedAuditRecord extends AuditReport {
  id: string;
  userId: string | null;
  userEmail: string | null;
  createdAtMs: number;
}

/**
 * Removes any undefined values recursively so Firestore addDoc never throws
 * on optional properties.
 */
function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    const cleanObj: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (val !== undefined) {
        cleanObj[key] = stripUndefined(val);
      }
    }
    return cleanObj as T;
  }
  return value;
}

/**
 * Strips bulky apiRequest.requestBody and rawApiResponseSummary payloads from
 * claims before persisting to Firestore qbr_audits to keep documents lean.
 */
function compactClaimsForFirestore(claims: AuditedClaim[]): AuditedClaim[] {
  return claims.map((claim) => ({
    ...claim,
    apiRequest: {
      ...claim.apiRequest,
      requestBody: null,
    },
    rawApiResponseSummary: {
      queried: claim.rawApiResponseSummary.queried,
      httpStatus: claim.rawApiResponseSummary.httpStatus,
      returnedMetrics: null,
      note: "",
    },
  }));
}

export async function saveAuditToFirestore(
  report: AuditReport,
  user: { uid: string; email: string | null } | null
): Promise<{ id: string | null; error: string | null }> {
  if (!isFirebaseConfigured()) {
    return { id: null, error: "Firebase is not configured." };
  }

  try {
    const db = getFirestoreDb();
    const payload = stripUndefined({
      ...report,
      claims: compactClaimsForFirestore(report.claims),
      userId: user?.uid ?? null,
      userEmail: user?.email ?? null,
      createdAtMs: Date.now(),
    });

    const docRef = await addDoc(collection(db, COLLECTION_NAME), payload);
    return { id: docRef.id, error: null };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to save audit to Firestore.";
    return { id: null, error: message };
  }
}

export async function fetchRecentAudits(
  userId: string | null
): Promise<{ records: SavedAuditRecord[]; error: string | null }> {
  if (!isFirebaseConfigured() || !userId) {
    return { records: [], error: null };
  }

  try {
    const db = getFirestoreDb();
    const auditsRef = collection(db, COLLECTION_NAME);

    // Filter strictly by userId and sort client-side by createdAtMs descending
    // so each user only sees their own audits without needing a composite index.
    const q = query(auditsRef, where("userId", "==", userId));

    const snapshot = await getDocs(q);
    const records: SavedAuditRecord[] = snapshot.docs.map((doc) => {
      const data = doc.data() as Omit<SavedAuditRecord, "id">;
      return {
        ...data,
        id: doc.id,
      };
    });

    records.sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0));
    return { records: records.slice(0, 15), error: null };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Could not load recent audits from Firestore.";
    return { records: [], error: message };
  }
}
