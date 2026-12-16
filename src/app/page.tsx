"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { User, onAuthStateChanged } from "firebase/auth";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  FileText,
  Lock,
  LogIn,
  LogOut,
  Pencil,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  Trash2,
  Upload,
  X,
  XCircle,
} from "lucide-react";
import { AuditReport, AuditedClaim } from "@/lib/audit-engine";
import { ParsedSlide, parsePptxSlides } from "@/lib/pptx-parser";
import {
  getFirebaseAuth,
  getStoredGoogleAccessToken,
  isFirebaseConfigured,
  signInWithGoogle,
  signOutFromGoogle,
} from "@/lib/firebase";
import {
  SavedAuditRecord,
  fetchRecentAudits,
  saveAuditToFirestore,
} from "@/lib/firestore-audits";
import {
  SavedClient,
  deleteClientFromFirestore,
  fetchUserClients,
  saveClientToFirestore,
  updateClientInFirestore,
} from "@/lib/firestore-clients";
import { validateBrandRegex } from "@/lib/brand-regex";
import {
  DateRangePreset,
  isWithinLastThreeDays,
  resolvePresetDateRange,
} from "@/lib/date-ranges";

type UiUnit = "number" | "percent" | "position" | "currency";

interface UiClaim {
  id: string;
  slideNumber: number;
  slideNumbers: number[];
  metricLabel: string;
  metricType: string;
  source: "GA4" | "GSC" | "SHEET" | "UNSUPPORTED";
  dateRange: string;
  claimedValue: number | null;
  actualValue: number | null;
  unit: UiUnit;
  rawClaimText: string;
  isVerifiable: boolean;
  unverifiedReason?: string | null;
  note?: string | null;
}

interface EvaluatedUiClaim extends UiClaim {
  status: "MATCH" | "MISMATCH" | "UNVERIFIED_FLAGGED";
  diffAbsolute: number | null;
  diffPercent: number | null;
}

interface UiAudit {
  id: string;
  deckName: string;
  clientName: string;
  createdAt: string;
  slidesScanned: number | string;
  ga4PropertyId: string;
  gscSiteUrl: string;
  claims: UiClaim[];
  narrativeExecutiveSummary?: string;
  narrativeVerifiedLines?: string[];
  narrativeWarningLines?: string[];
}

interface SelectedFileDisplay {
  name: string;
  size: string;
}

interface ToastState {
  message: string;
  tone: "success" | "warning" | "error" | "info";
}

interface ConnectionCheckResult {
  ok: boolean;
  status: "connected" | "expired" | "error";
  message: string;
  permissionLevel?: string;
}

const DEMO_CLIENTS: SavedClient[] = [
  {
    id: "client-scoopshop",
    userId: "demo",
    name: "Scoopshop",
    ga4PropertyId: "482910563",
    gscSiteUrl: "sc-domain:scoopshop.com",
    createdAt: "2026-12-13T10:00:00.000Z",
    isDemo: true,
  },
];

function getClientNameFromReport(report: AuditReport): string {
  if (report.clientName && report.clientName.trim().length > 0) {
    return report.clientName.trim();
  }
  if (report.deckTitle) {
    const dashIndex = report.deckTitle.indexOf("—");
    if (dashIndex > 0) {
      return report.deckTitle.slice(0, dashIndex).trim();
    }
    return report.deckTitle;
  }
  if (report.gscSiteUrl) {
    return report.gscSiteUrl
      .replace(/^sc-domain:/i, "")
      .replace(/^https?:\/\//i, "")
      .replace(/\/$/, "");
  }
  if (report.ga4PropertyId) {
    return `GA4 ${report.ga4PropertyId}`;
  }
  return "Client QBR";
}

function formatCreatedAt(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return isoString;
  }
  return date.toLocaleString(undefined, {
    month: "short",
    day: "2-digit",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function mapAuditedClaimToUi(claim: AuditedClaim): UiClaim {
  const unit: UiUnit =
    claim.unit === "percent"
      ? "percent"
      : claim.metricType === "gsc_position"
      ? "position"
      : "number";

  const dateRange =
    claim.startDate && claim.endDate
      ? `${claim.startDate} to ${claim.endDate}`
      : claim.dateRangeText || "Missing / Unspecified";

  const canVerify =
    claim.status !== "UNVERIFIED_FLAGGED" && claim.actualValue !== null;

  const slideNumbers =
    claim.slideNumbers && claim.slideNumbers.length > 0
      ? claim.slideNumbers
      : [claim.slideNumber];

  return {
    id: claim.id,
    slideNumber: claim.slideNumber,
    slideNumbers,
    metricLabel: claim.metricLabel,
    metricType: claim.metricType,
    source: claim.sourceSystem,
    dateRange,
    claimedValue: claim.claimedValue,
    actualValue: claim.actualValue,
    unit,
    rawClaimText: claim.claimText,
    isVerifiable: canVerify,
    unverifiedReason:
      claim.flagReason ??
      claim.unverifiableReason ??
      "Could not be validated against GA4, GSC, or Master Sheet.",
    note:
      claim.sourceSystem === "SHEET" && claim.status === "UNVERIFIED_FLAGGED"
        ? claim.rawApiResponseSummary?.note ||
          claim.flagReason ||
          claim.unverifiableReason ||
          null
        : null,
  };
}

function mapReportToUiAudit(report: AuditReport, fallbackId?: string): UiAudit {
  const warningLines = [
    ...(report.narrative?.mismatchAlerts ?? []),
    ...(report.narrative?.unverifiedWarnings ?? []),
  ];

  return {
    id: report.id ?? fallbackId ?? `audit-${report.createdAt}`,
    deckName: report.deckFileName,
    clientName: getClientNameFromReport(report),
    createdAt: formatCreatedAt(report.createdAt),
    slidesScanned: report.slideCount ?? "—",
    ga4PropertyId: report.ga4PropertyId || "",
    gscSiteUrl: report.gscSiteUrl || "",
    claims: report.claims.map(mapAuditedClaimToUi),
    narrativeExecutiveSummary: report.narrative?.executiveSummary,
    narrativeVerifiedLines: report.narrative?.verifiedHighlights,
    narrativeWarningLines: warningLines,
  };
}

function getUserInitial(user: User): string {
  const raw = (user.displayName || user.email || "U").trim();
  return raw.charAt(0).toUpperCase() || "U";
}

/**
 * Formats numbers cleanly according to their metric unit
 */
function formatMetricValue(value: number | null | undefined, unit: UiUnit): string {
  if (value === null || value === undefined) return "—";
  if (unit === "percent") return `${Number(value).toFixed(2).replace(/\.00$/, "")}%`;
  if (unit === "position") return `#${Number(value).toFixed(1)}`;
  if (unit === "currency") return `$${Number(value).toLocaleString()}`;
  return Number(value).toLocaleString();
}

/**
 * Dynamically evaluates each claim against the selected rounding tolerance %
 */
function evaluateClaim(claim: UiClaim, tolerancePercent: number): EvaluatedUiClaim {
  if (!claim.isVerifiable || claim.actualValue === null || claim.claimedValue === null) {
    return {
      ...claim,
      status: "UNVERIFIED_FLAGGED",
      diffAbsolute: null,
      diffPercent: null,
    };
  }

  const diffAbsolute = claim.claimedValue - claim.actualValue;
  if (claim.actualValue === 0) {
    const isZeroMatch = claim.claimedValue === 0;
    return {
      ...claim,
      status: isZeroMatch ? "MATCH" : "MISMATCH",
      diffAbsolute,
      diffPercent: isZeroMatch ? 0 : null,
    };
  }

  const diffPercent = (diffAbsolute / Math.abs(claim.actualValue)) * 100;
  const isMatch = Math.abs(diffPercent) <= tolerancePercent;

  return {
    ...claim,
    status: isMatch ? "MATCH" : "MISMATCH",
    diffAbsolute,
    diffPercent,
  };
}

function ConnectionStatusPill({ result }: { result: ConnectionCheckResult }) {
  const pillStyle =
    result.status === "connected"
      ? "bg-emerald-50 text-emerald-700 border border-emerald-200/80"
      : result.status === "expired"
      ? "bg-amber-50 text-amber-700 border border-amber-200/80"
      : "bg-rose-50 text-rose-700 border border-rose-200/80";

  const statusLabel =
    result.status === "connected"
      ? "Connected"
      : result.status === "expired"
      ? "Session expired"
      : "Error / No Access";

  return (
    <div
      className={`mt-2 inline-flex flex-wrap items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-bold ${pillStyle}`}
    >
      <span>{statusLabel}</span>
      <span className="font-medium opacity-80">&bull; {result.message}</span>
    </div>
  );
}

export default function App() {
  // Real Firebase Auth & OAuth token state
  const [user, setUser] = useState<User | null>(null);
  const [googleAccessToken, setGoogleAccessToken] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);

  // Saved Client Roster & Isolated Demo vs Real State
  const [isDemoMode, setIsDemoMode] = useState(false);
  const [savedClients, setSavedClients] = useState<SavedClient[]>([]);
  const [selectedSavedClientId, setSelectedSavedClientId] = useState<string | null>(
    null
  );
  const [selectedDemoClientId, setSelectedDemoClientId] = useState<string | null>(
    DEMO_CLIENTS[0].id
  );
  const [clientsLoading, setClientsLoading] = useState(false);
  const [tolerance, setTolerance] = useState(2);
  const [dateRangePreset, setDateRangePreset] = useState<DateRangePreset>("auto");
  const [customStartDate, setCustomStartDate] = useState("");
  const [customEndDate, setCustomEndDate] = useState("");

  // "+ Add / Edit Client" Modal State
  const [isAddClientOpen, setIsAddClientOpen] = useState(false);
  const [editingClientId, setEditingClientId] = useState<string | null>(null);
  const [confirmDeleteInModal, setConfirmDeleteInModal] = useState(false);
  const [modalClientName, setModalClientName] = useState("");
  const [modalGa4Id, setModalGa4Id] = useState("");
  const [modalGscUrl, setModalGscUrl] = useState("");
  const [modalBrandRegex, setModalBrandRegex] = useState("");
  const [modalSheetTabName, setModalSheetTabName] = useState("");
  const [modalClientEmails, setModalClientEmails] = useState("");
  const [modalBrandRegexError, setModalBrandRegexError] = useState<string | null>(
    null
  );
  const [isVerifyingModal, setIsVerifyingModal] = useState(false);
  const [modalGa4Status, setModalGa4Status] = useState<ConnectionCheckResult | null>(
    null
  );
  const [modalGscStatus, setModalGscStatus] = useState<ConnectionCheckResult | null>(
    null
  );

  // Deck Upload State (starts empty)
  const [selectedRawFile, setSelectedRawFile] = useState<File | null>(null);
  const [parsedPptxSlides, setParsedPptxSlides] = useState<ParsedSlide[] | null>(null);
  const [selectedFile, setSelectedFile] = useState<SelectedFileDisplay | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [legacyPptWarning, setLegacyPptWarning] = useState(false);
  const [isAuditing, setIsAuditing] = useState(false);
  const [auditProgressText, setAuditProgressText] = useState(
    "Analyzing slides & querying APIs..."
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const loadedHistoryUidRef = useRef<string | null | undefined>(undefined);
  const loadedClientsUidRef = useRef<string | null | undefined>(undefined);

  // View & Audits State (home screen shown first via showWorkspace=false)
  const [showWorkspace, setShowWorkspace] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [realAudits, setRealAudits] = useState<UiAudit[]>([]);
  const [demoAudits, setDemoAudits] = useState<UiAudit[]>([]);
  const [activeRealAuditId, setActiveRealAuditId] = useState<string | null>(null);
  const [activeDemoAuditId, setActiveDemoAuditId] = useState<string | null>(null);
  const [narrativeTab, setNarrativeTab] = useState<"verified" | "warnings">("verified");
  const [tableFilter, setTableFilter] = useState<
    "ALL" | "MATCH" | "MISMATCH" | "UNVERIFIED_FLAGGED"
  >("ALL");
  const [copied, setCopied] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const displayedClients = isDemoMode ? DEMO_CLIENTS : savedClients;
  const displayedAudits = isDemoMode ? demoAudits : realAudits;
  const selectedClientId = isDemoMode ? selectedDemoClientId : selectedSavedClientId;
  const activeAuditId = isDemoMode ? activeDemoAuditId : activeRealAuditId;

  const selectedClient = useMemo(
    () => displayedClients.find((c) => c.id === selectedClientId) ?? null,
    [displayedClients, selectedClientId]
  );

  const effectiveDatePreset: DateRangePreset = isDemoMode ? "auto" : dateRangePreset;

  const resolvedDateRange = useMemo(() => {
    if (effectiveDatePreset === "auto") {
      return null;
    }
    if (effectiveDatePreset === "custom") {
      return {
        startDate: customStartDate.trim(),
        endDate: customEndDate.trim(),
      };
    }
    return resolvePresetDateRange(effectiveDatePreset);
  }, [effectiveDatePreset, customStartDate, customEndDate]);

  const customDateError = useMemo(() => {
    if (effectiveDatePreset !== "custom") return null;
    if (!customStartDate.trim() || !customEndDate.trim()) {
      return "Select both a Start Date and End Date.";
    }
    if (customStartDate > customEndDate) {
      return "Start Date must be on or before End Date.";
    }
    return null;
  }, [effectiveDatePreset, customStartDate, customEndDate]);

  const showGscLagNote = useMemo(() => {
    if (!resolvedDateRange || customDateError) return false;
    return isWithinLastThreeDays(resolvedDateRange.endDate);
  }, [resolvedDateRange, customDateError]);

  const showToast = useCallback(
    (message: string, tone: ToastState["tone"] = "info") => {
      if (toastTimeoutRef.current) {
        clearTimeout(toastTimeoutRef.current);
      }
      setToast({ message, tone });
      toastTimeoutRef.current = setTimeout(() => {
        setToast((prev) => (prev?.message === message ? null : prev));
      }, 3600);
    },
    []
  );

  const loadHistory = useCallback(async (uid: string | null) => {
    if (!uid) {
      loadedHistoryUidRef.current = null;
      setRealAudits([]);
      setActiveRealAuditId(null);
      return;
    }
    const { records } = await fetchRecentAudits(uid);
    loadedHistoryUidRef.current = uid;
    setRealAudits(
      records.map((rec: SavedAuditRecord) => mapReportToUiAudit(rec, rec.id))
    );
  }, []);

  const loadUserClients = useCallback(async (uid: string | null) => {
    if (!uid) {
      loadedClientsUidRef.current = null;
      setSavedClients([]);
      setSelectedSavedClientId(null);
      return;
    }
    setClientsLoading(true);
    const { clients: fetchedClients } = await fetchUserClients(uid);
    loadedClientsUidRef.current = uid;
    setSavedClients(fetchedClients);
    setSelectedSavedClientId((prev) =>
      prev && fetchedClients.some((c) => c.id === prev) ? prev : null
    );
    setClientsLoading(false);
  }, []);

  useEffect(() => {
    if (!isFirebaseConfigured()) {
      return;
    }

    const auth = getFirebaseAuth();
    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      if (!firebaseUser) {
        setGoogleAccessToken(null);
      } else {
        setGoogleAccessToken(getStoredGoogleAccessToken());
      }
      void loadHistory(firebaseUser?.uid ?? null);
      void loadUserClients(firebaseUser?.uid ?? null);
    });

    return () => unsubscribe();
  }, [loadHistory, loadUserClients]);

  // Active Audit & Live Tolerance Re-evaluation
  const activeAudit = useMemo(
    () =>
      activeAuditId
        ? displayedAudits.find((a) => a.id === activeAuditId) || null
        : null,
    [displayedAudits, activeAuditId]
  );

  const evaluatedClaims = useMemo(
    () => (activeAudit ? activeAudit.claims.map((c) => evaluateClaim(c, tolerance)) : []),
    [activeAudit, tolerance]
  );

  const stats = useMemo(() => {
    const total = evaluatedClaims.length;
    const matched = evaluatedClaims.filter((c) => c.status === "MATCH").length;
    const mismatched = evaluatedClaims.filter((c) => c.status === "MISMATCH").length;
    const unverified = evaluatedClaims.filter(
      (c) => c.status === "UNVERIFIED_FLAGGED"
    ).length;
    const accuracy = total > 0 ? Math.round((matched / total) * 100) : 0;

    return {
      total,
      matched,
      mismatched,
      unverified,
      accuracy,
      matchedPct: total > 0 ? Math.round((matched / total) * 100) : 0,
      mismatchedPct: total > 0 ? Math.round((mismatched / total) * 100) : 0,
      unverifiedPct: total > 0 ? Math.round((unverified / total) * 100) : 0,
    };
  }, [evaluatedClaims]);

  const filteredClaims = useMemo(() => {
    if (tableFilter === "ALL") return evaluatedClaims;
    return evaluatedClaims.filter((c) => c.status === tableFilter);
  }, [evaluatedClaims, tableFilter]);

  // Grounded Narrative Text Generator (Strictly verified facts vs flagged warnings)
  const narrativeContent = useMemo(() => {
    const verifiedClaims = evaluatedClaims.filter((c) => c.status === "MATCH");
    const flaggedClaims = evaluatedClaims.filter((c) => c.status !== "MATCH");

    const slideTag = (c: EvaluatedUiClaim) =>
      c.slideNumbers.length > 1
        ? `Slides ${c.slideNumbers.join(", ")}`
        : `Slide ${c.slideNumber}`;

    const verifiedLines = verifiedClaims.map(
      (c) =>
        `${slideTag(c)} (${c.metricLabel}): Confirmed at ${formatMetricValue(
          c.actualValue,
          c.unit
        )} via ${c.source} for ${c.dateRange} (deck claimed ${formatMetricValue(
          c.claimedValue,
          c.unit
        )}, within ±${tolerance}% tolerance).`
    );

    const warningLines = flaggedClaims.map((c) =>
      c.status === "MISMATCH"
        ? `${slideTag(c)} (${c.metricLabel}): MISMATCH — Deck states ${formatMetricValue(
            c.claimedValue,
            c.unit
          )}, but live ${c.source} returned ${formatMetricValue(c.actualValue, c.unit)} (${
            c.diffPercent !== null
              ? `${c.diffPercent > 0 ? "+" : ""}${c.diffPercent.toFixed(1)}% variance`
              : "unbounded variance"
          }). Update slide before sending.`
        : `${slideTag(c)} (${c.metricLabel}): UNVERIFIED — "${c.rawClaimText}" cannot be validated against GA4, GSC, or Master Sheet (${
            c.unverifiedReason || "Missing context or unsupported metric."
          }). Remove or label as external estimate.`
    );

    return { verifiedLines, warningLines };
  }, [evaluatedClaims, tolerance]);

  // Handlers
  const handleSignIn = async () => {
    setAuthLoading(true);
    try {
      const result = await signInWithGoogle();
      setUser(result.user);
      setGoogleAccessToken(result.accessToken);
      if (!result.accessToken) {
        showToast(
          "Signed in, but Google OAuth token was not returned. Re-try to grant API scopes.",
          "warning"
        );
      } else {
        showToast("Signed in with Google.", "success");
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Google Sign-In failed.";
      showToast(message, "error");
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSignOut = async () => {
    setAuthLoading(true);
    try {
      await signOutFromGoogle();
      setUser(null);
      setGoogleAccessToken(null);
      setSavedClients([]);
      setSelectedSavedClientId(null);
      setRealAudits([]);
      setActiveRealAuditId(null);
      showToast("Signed out of Google OAuth session.", "info");
    } finally {
      setAuthLoading(false);
    }
  };

  const openAddClientModal = () => {
    setEditingClientId(null);
    setConfirmDeleteInModal(false);
    setModalClientName("");
    setModalGa4Id("");
    setModalGscUrl("");
    setModalBrandRegex("");
    setModalSheetTabName("");
    setModalClientEmails("");
    setModalBrandRegexError(null);
    setModalGa4Status(null);
    setModalGscStatus(null);
    setIsAddClientOpen(true);
  };

  const openEditClientModal = (client: SavedClient) => {
    setEditingClientId(client.id);
    setConfirmDeleteInModal(false);
    setModalClientName(client.name);
    setModalGa4Id(client.ga4PropertyId);
    setModalGscUrl(client.gscSiteUrl);
    setModalBrandRegex(client.brandRegex ?? "");
    setModalSheetTabName(client.sheetTabName ?? "");
    setModalClientEmails((client.clientEmails ?? []).join(", "));
    setModalBrandRegexError(null);
    setModalGa4Status(null);
    setModalGscStatus(null);
    setIsAddClientOpen(true);
  };

  const handleVerifyAndSaveClient = async (event: React.FormEvent) => {
    event.preventDefault();

    const cleanName = modalClientName.trim();
    const cleanGa4 = modalGa4Id.trim();
    const cleanGsc = modalGscUrl.trim();
    const cleanBrandRegex = modalBrandRegex.trim();

    setModalBrandRegexError(null);
    if (cleanBrandRegex) {
      const regexCheck = validateBrandRegex(cleanBrandRegex);
      if (!regexCheck.valid) {
        setModalBrandRegexError(
          regexCheck.error ?? "Invalid regular expression."
        );
        return;
      }
    }

    if (!cleanName) {
      showToast("Please enter a Client Name.", "warning");
      return;
    }

    if (!cleanGa4 && !cleanGsc) {
      showToast(
        "Enter at least one GA4 Property ID or Search Console Site URL.",
        "warning"
      );
      return;
    }

    if (!user) {
      showToast("Sign in with Google first to verify and save a client.", "warning");
      return;
    }

    if (!googleAccessToken) {
      const expiredRes: ConnectionCheckResult = {
        ok: false,
        status: "expired",
        message: "Sign in with Google first to verify GA4 & GSC access.",
      };
      if (cleanGa4) setModalGa4Status(expiredRes);
      if (cleanGsc) setModalGscStatus(expiredRes);
      showToast("Sign in with Google first to verify GA4 & GSC access.", "warning");
      return;
    }

    setIsVerifyingModal(true);
    try {
      const response = await fetch("/api/verify-access", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ga4PropertyId: cleanGa4,
          gscSiteUrl: cleanGsc,
          googleAccessToken,
        }),
      });

      const data = (await response.json()) as {
        ga4?: ConnectionCheckResult | null;
        gsc?: ConnectionCheckResult | null;
        error?: string;
      };

      if (!response.ok) {
        if (response.status === 401) {
          const expiredRes: ConnectionCheckResult = {
            ok: false,
            status: "expired",
            message: "Session expired — Sign in with Google again",
          };
          if (cleanGa4) setModalGa4Status(expiredRes);
          if (cleanGsc) setModalGscStatus(expiredRes);
        }
        showToast(data.error || "Verification failed — client not saved.", "error");
        return;
      }

      setModalGa4Status(data.ga4 ?? null);
      setModalGscStatus(data.gsc ?? null);

      const ga4Ok = !cleanGa4 || Boolean(data.ga4?.ok);
      const gscOk = !cleanGsc || Boolean(data.gsc?.ok);

      if (!ga4Ok || !gscOk) {
        const anyExpired =
          data.ga4?.status === "expired" || data.gsc?.status === "expired";
        showToast(
          anyExpired
            ? "Session expired — Sign in with Google again."
            : "Verification failed — fix the flagged property/URL before saving.",
          anyExpired ? "warning" : "error"
        );
        return;
      }

      const parsedEmails = modalClientEmails
        .split(",")
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean);

      if (editingClientId) {
        const existingClient = savedClients.find((c) => c.id === editingClientId);
        const { client: updatedClient, error: updateError } =
          await updateClientInFirestore(editingClientId, {
            userId: user.uid,
            name: cleanName,
            ga4PropertyId: cleanGa4,
            gscSiteUrl: cleanGsc,
            brandRegex: cleanBrandRegex || undefined,
            sheetTabName: modalSheetTabName.trim() || undefined,
            clientEmails: parsedEmails.length > 0 ? parsedEmails : undefined,
            createdAt: existingClient?.createdAt,
          });

        if (!updatedClient || updateError) {
          showToast(
            updateError || "Failed to update client in Firestore.",
            "error"
          );
          return;
        }

        setSavedClients((prev) =>
          prev.map((c) => (c.id === updatedClient.id ? updatedClient : c))
        );
        setSelectedSavedClientId(updatedClient.id);
        setIsDemoMode(false);
        setIsAddClientOpen(false);
        showToast(`Verified & updated "${updatedClient.name}".`, "success");
        return;
      }

      const { client: savedClient, error: saveError } = await saveClientToFirestore({
        userId: user.uid,
        name: cleanName,
        ga4PropertyId: cleanGa4,
        gscSiteUrl: cleanGsc,
        brandRegex: cleanBrandRegex || undefined,
        sheetTabName: modalSheetTabName.trim() || undefined,
        clientEmails: parsedEmails.length > 0 ? parsedEmails : undefined,
      });

      if (!savedClient || saveError) {
        showToast(
          saveError || "Failed to save client to Firestore.",
          "error"
        );
        return;
      }

      setSavedClients((prev) => [
        savedClient,
        ...prev.filter((c) => c.id !== savedClient.id),
      ]);
      setSelectedSavedClientId(savedClient.id);
      setIsDemoMode(false);
      setIsAddClientOpen(false);
      showToast(`Verified & saved "${savedClient.name}" to your roster.`, "success");
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to verify client access.";
      showToast(message, "error");
    } finally {
      setIsVerifyingModal(false);
    }
  };

  const handleDeleteClient = async (client: SavedClient) => {
    if (client.isDemo) {
      return;
    }

    const { ok, error } = await deleteClientFromFirestore(client.id);
    if (!ok) {
      showToast(error || "Failed to delete client.", "error");
      return;
    }

    setSavedClients((prev) => prev.filter((item) => item.id !== client.id));
    if (selectedSavedClientId === client.id) {
      setSelectedSavedClientId(null);
    }
    showToast(`Removed "${client.name}" from roster.`, "info");
  };

  const handleFileSelection = async (file?: File | null) => {
    if (!file) return;
    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith(".ppt") && !lowerName.endsWith(".pptx")) {
      setLegacyPptWarning(true);
      setSelectedRawFile(null);
      setParsedPptxSlides(null);
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      showToast("Legacy .ppt detected. Please export as .pptx or .pdf.", "warning");
      return;
    }
    if (!lowerName.endsWith(".pdf") && !lowerName.endsWith(".pptx")) {
      showToast("Unsupported format. Upload a .pdf or .pptx QBR deck.", "error");
      return;
    }

    setLegacyPptWarning(false);
    const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
    const sizeLabel =
      sizeMb === "0.0"
        ? `${Math.max(1, Math.round(file.size / 1024))} KB`
        : `${sizeMb} MB`;

    if (lowerName.endsWith(".pptx")) {
      try {
        const slides = await parsePptxSlides(await file.arrayBuffer());
        const hasReadableText = slides.some((s) => s.text.trim().length > 0);
        if (!hasReadableText) {
          setSelectedRawFile(null);
          setParsedPptxSlides(null);
          setSelectedFile(null);
          if (fileInputRef.current) fileInputRef.current.value = "";
          showToast(
            "No readable text found in this .pptx file. Try exporting as .pdf.",
            "warning"
          );
          return;
        }
        setParsedPptxSlides(slides);
        setSelectedRawFile(file);
        setSelectedFile({
          name: file.name,
          size: `${sizeLabel} • ${slides.length} slides`,
        });
        showToast(
          `Parsed "${file.name}" (${slides.length} slides) — ready to fact check.`,
          "success"
        );
      } catch {
        setSelectedRawFile(null);
        setParsedPptxSlides(null);
        setSelectedFile(null);
        if (fileInputRef.current) fileInputRef.current.value = "";
        showToast(
          "Could not unpack .pptx file. Please check the file or export as .pdf.",
          "error"
        );
      }
      return;
    }

    setParsedPptxSlides(null);
    setSelectedRawFile(file);
    setSelectedFile({
      name: file.name,
      size: sizeLabel,
    });
    showToast(`Loaded "${file.name}" — ready to fact check.`, "success");
  };

  const handleClearDeck = (e: React.MouseEvent) => {
    e.stopPropagation();
    setSelectedRawFile(null);
    setParsedPptxSlides(null);
    setSelectedFile(null);
    setLegacyPptWarning(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
    setActiveRealAuditId(null);
    setActiveDemoAuditId(null);
  };

  const executeAuditRequest = async () => {
    const targetClient = selectedClient;

    if (!targetClient) {
      showToast("Select or add a client first.", "warning");
      return;
    }
    if (!parsedPptxSlides && !selectedRawFile) {
      showToast("Upload a .pdf or .pptx deck first.", "warning");
      return;
    }

    const useSampleData = isDemoMode;
    if (!useSampleData && effectiveDatePreset !== "auto") {
      if (customDateError || !resolvedDateRange) {
        showToast(
          customDateError || "Select a valid Start Date and End Date.",
          "warning"
        );
        return;
      }
    }

    setAuditProgressText(
      useSampleData
        ? "Analyzing slides & verifying Scoopshop demo..."
        : "Analyzing slides & querying APIs..."
    );
    setIsAuditing(true);

    try {
      const formData = new FormData();
      formData.append("ga4PropertyId", targetClient.ga4PropertyId.trim());
      formData.append("gscSiteUrl", targetClient.gscSiteUrl.trim());
      formData.append("clientName", targetClient.name);
      formData.append(
        "sheetTabName",
        targetClient.sheetTabName?.trim() || targetClient.name
      );
      if (targetClient.brandRegex?.trim()) {
        formData.append("brandRegex", targetClient.brandRegex.trim());
      }
      formData.append("tolerancePercent", String(tolerance));
      formData.append("googleAccessToken", googleAccessToken ?? "");
      formData.append("useSampleData", useSampleData ? "true" : "false");

      if (!useSampleData && resolvedDateRange) {
        formData.append("overrideStartDate", resolvedDateRange.startDate);
        formData.append("overrideEndDate", resolvedDateRange.endDate);
      }

      if (parsedPptxSlides) {
        formData.append("slidesJson", JSON.stringify(parsedPptxSlides));
        formData.append(
          "deckFileName",
          selectedFile?.name || selectedRawFile?.name || "presentation.pptx"
        );
        formData.append("slideCount", String(parsedPptxSlides.length));
      } else if (selectedRawFile) {
        formData.append("deck", selectedRawFile);
      }

      const response = await fetch("/api/audit", {
        method: "POST",
        body: formData,
      });

      const payload = (await response.json()) as AuditReport & { error?: string };

      if (!response.ok) {
        throw new Error(payload.error || `Audit failed (HTTP ${response.status}).`);
      }

      const optimisticId = `audit-${Date.now()}`;
      const mappedAudit = mapReportToUiAudit(payload, optimisticId);

      if (useSampleData) {
        setDemoAudits((prev) => [mappedAudit, ...prev]);
        setActiveDemoAuditId(optimisticId);
        setTableFilter("ALL");
        setIsAuditing(false);
        showToast("Scoopshop demo audit complete.", "success");
        return;
      }

      // Live audit: render immediately and persist to real Firestore qbr_audits asynchronously
      setIsDemoMode(false);
      setRealAudits((prev) => [mappedAudit, ...prev]);
      setActiveRealAuditId(optimisticId);
      setTableFilter("ALL");
      setIsAuditing(false);

      showToast("Audit complete — all claims cross-checked.", "success");

      void saveAuditToFirestore(
        payload,
        user ? { uid: user.uid, email: user.email } : null
      ).then((saved) => {
        if (!saved.id) return;
        const persistedId = saved.id;
        setRealAudits((prev) =>
          prev.map((item) =>
            item.id === optimisticId ? { ...item, id: persistedId } : item
          )
        );
        setActiveRealAuditId((current) =>
          current === optimisticId ? persistedId : current
        );
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to run QBR fact check.";
      showToast(message, "error");
      setIsAuditing(false);
    }
  };

  const handleRunFactCheck = () => {
    void executeAuditRequest();
  };

  const handleLoadSampleDemo = () => {
    setShowWorkspace(true);
    setIsDemoMode(true);
    setDateRangePreset("auto");
    setSelectedDemoClientId("client-scoopshop");
    setActiveDemoAuditId(null);
    setSelectedRawFile(null);
    setParsedPptxSlides(null);
    setSelectedFile(null);
    setLegacyPptWarning(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
    showToast("Demo Mode: Scoopshop selected — upload your QBR deck to run Fact Check.", "info");
  };

  const handleSwitchToClients = () => {
    setIsDemoMode(false);
    setSelectedRawFile(null);
    setParsedPptxSlides(null);
    setSelectedFile(null);
    setLegacyPptWarning(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
    const currentUid = user?.uid ?? null;
    if (loadedHistoryUidRef.current !== currentUid) {
      void loadHistory(currentUid);
    }
    if (loadedClientsUidRef.current !== currentUid) {
      void loadUserClients(currentUid);
    }
    showToast("Showing your saved Clients & Firestore history.", "info");
  };

  const handleCopyNarrative = () => {
    if (!activeAudit) return;
    const textToCopy =
      narrativeTab === "verified"
        ? `VERIFIED QBR FACTS (${activeAudit.deckName}):\n` +
          narrativeContent.verifiedLines.map((l) => `• ${l}`).join("\n")
        : `FLAGGED WARNINGS & ACTION ITEMS (${activeAudit.deckName}):\n` +
          narrativeContent.warningLines.map((l) => `• ${l}`).join("\n");

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(textToCopy).catch(() => {});
    }
    setCopied(true);
    showToast("Narrative copied to clipboard.", "success");
    setTimeout(() => setCopied(false), 2000);
  };

  const handleSelectHistoryAudit = (audit: UiAudit) => {
    if (isDemoMode) {
      setActiveDemoAuditId(audit.id);
    } else {
      setActiveRealAuditId(audit.id);
    }
    const matchingClient = displayedClients.find(
      (c) =>
        (audit.ga4PropertyId && c.ga4PropertyId === audit.ga4PropertyId) ||
        (audit.gscSiteUrl && c.gscSiteUrl === audit.gscSiteUrl)
    );
    if (matchingClient) {
      if (isDemoMode) {
        setSelectedDemoClientId(matchingClient.id);
      } else {
        setSelectedSavedClientId(matchingClient.id);
      }
    }
    setSelectedRawFile(null);
    setParsedPptxSlides(null);
    setSelectedFile({ name: audit.deckName, size: "Saved Report" });
    setTableFilter("ALL");
    showToast(`Opened saved audit: ${audit.deckName}`, "info");
  };

  const toastMarkup = toast && (
    <div className="fixed bottom-6 right-6 z-[60] flex items-center gap-3 bg-white text-slate-900 px-4 py-3 rounded-xl shadow-lg border border-slate-200 transition-all">
      <span
        className={`w-2 h-2 rounded-full shrink-0 ${
          toast.tone === "success"
            ? "bg-emerald-500"
            : toast.tone === "warning"
            ? "bg-amber-500"
            : toast.tone === "error"
            ? "bg-rose-500"
            : "bg-indigo-600"
        }`}
      />
      <span className="text-sm font-medium tracking-tight">{toast.message}</span>
      <button
        type="button"
        onClick={() => setToast(null)}
        className="text-slate-400 hover:text-slate-700 transition-colors cursor-pointer"
        aria-label="Close notification"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );

  if (!showWorkspace) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col justify-between font-sans antialiased selection:bg-indigo-600 selection:text-white">
        {toastMarkup}

        {/* Top Header */}
        <header className="sticky top-0 z-30 h-14 bg-white/90 backdrop-blur-md border-b border-slate-200">
          <div className="max-w-6xl h-full mx-auto px-4 sm:px-6 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center shadow-xs">
                <ShieldCheck className="w-4 h-4 text-white" />
              </div>
              <span className="text-slate-900 text-base font-semibold tracking-tight">
                DataSure
              </span>
              <span className="text-slate-300">/</span>
              <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200/70 text-xs font-medium">
                Fact Checker
              </span>
            </div>
          </div>
        </header>

        {/* Center Hero */}
        <main className="max-w-3xl w-full mx-auto px-4 sm:px-6 my-auto py-16">
          <h1 className="text-4xl sm:text-6xl font-semibold tracking-tight text-slate-900 leading-[1.08]">
            Fact-check every QBR slide before it hits the client.
          </h1>
          <p className="text-base sm:text-lg text-slate-600 mt-5 max-w-2xl leading-relaxed">
            Upload any client PDF or PPTX deck to cross-validate SEO metrics against
            live Google Analytics 4, Search Console, and Master Sheet data in seconds.
          </p>

          <button
            type="button"
            onClick={() => setShowWorkspace(true)}
            className="mt-8 inline-flex items-center gap-2.5 h-11 px-5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium shadow-xs transition-all cursor-pointer active:scale-[0.99]"
          >
            <span>Launch Workspace</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </main>

        {/* Minimal Footer */}
        <footer className="border-t border-slate-200/80 bg-white/60">
          <div className="max-w-6xl w-full mx-auto px-4 sm:px-6 py-4 flex items-center justify-between gap-4 text-xs font-medium text-slate-500">
            <span>DataSure</span>
            <span>PDF &amp; PPTX &bull; GA4 &bull; Search Console</span>
          </div>
        </footer>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 font-sans antialiased selection:bg-indigo-600 selection:text-white pb-16">
      {/* Floating Toast Notification */}
      {toastMarkup}

      {/* ============================================================
          SECTION 1: STICKY TOP NAVIGATION BAR
         ============================================================ */}
      <header className="sticky top-0 z-30 h-14 bg-white/90 backdrop-blur-md border-b border-slate-200">
        <div className="max-w-6xl h-full mx-auto px-4 sm:px-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setShowWorkspace(false)}
              className="flex items-center gap-2.5 cursor-pointer text-left transition-opacity hover:opacity-85"
              title="Back to Home"
            >
              <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center shadow-xs">
                <ShieldCheck className="w-4 h-4 text-white" />
              </div>
              <h1 className="text-slate-900 text-base font-semibold tracking-tight">
                DataSure
              </h1>
            </button>
            <span className="hidden sm:inline text-slate-300">/</span>
            <span className="hidden sm:inline-flex px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200/70 text-xs font-medium">
              Fact Checker
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={openAddClientModal}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs sm:text-sm font-medium shadow-xs transition-all cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Add Client</span>
            </button>

            <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 border border-slate-200/70">
              <button
                type="button"
                disabled={isAuditing}
                onClick={handleSwitchToClients}
                className={`h-8 px-3 rounded-md text-xs font-medium transition-all cursor-pointer disabled:opacity-50 ${
                  !isDemoMode
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Clients
              </button>
              <button
                type="button"
                disabled={isAuditing}
                onClick={handleLoadSampleDemo}
                className={`h-8 px-3 rounded-md text-xs font-medium transition-all cursor-pointer disabled:opacity-50 ${
                  isDemoMode
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Demo
              </button>
            </div>

            <button
              type="button"
              onClick={() => setIsSettingsOpen(true)}
              aria-label="Data Connectors & Settings"
              title="Data Connectors & Settings"
              className="h-9 w-9 inline-flex items-center justify-center rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
            >
              <Settings className="w-4 h-4" />
            </button>

            {user ? (
              <div className="flex items-center gap-2 bg-white border border-slate-200 pl-1.5 pr-2.5 h-9 rounded-lg">
                <div className="w-6 h-6 rounded-md bg-slate-800 text-white text-xs font-semibold flex items-center justify-center">
                  {getUserInitial(user)}
                </div>
                <p className="hidden md:block text-xs font-medium text-slate-700 max-w-[140px] truncate">
                  {user.displayName || user.email}
                </p>
                <button
                  type="button"
                  disabled={authLoading}
                  onClick={() => void handleSignOut()}
                  className="p-1 rounded-md hover:bg-slate-100 text-slate-400 hover:text-slate-700 transition-colors cursor-pointer disabled:opacity-50"
                  title="Sign out"
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={authLoading}
                onClick={() => void handleSignIn()}
                className="inline-flex items-center gap-2 h-9 px-3.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs sm:text-sm font-medium transition-colors cursor-pointer disabled:opacity-50"
              >
                <LogIn className="w-3.5 h-3.5 text-indigo-600" />
                <span className="hidden sm:inline">
                  {authLoading ? "Connecting..." : "Sign in with Google"}
                </span>
                <span className="sm:hidden">Sign in</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-6 space-y-5">
        {/* ============================================================
            SECTION 2: COMPACT SETUP CONTROL STRIP
           ============================================================ */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left Card: Select Client Roster */}
          <div className="lg:col-span-7 bg-white rounded-xl border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.04)] p-5 flex flex-col justify-between">
            <div>
              <div className="mb-4 flex items-center justify-between gap-3">
                <div>
                  <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                    Step 01 &bull; Saved Roster
                  </p>
                  <h2 className="text-lg font-semibold tracking-tight text-slate-900 mt-0.5">
                    Select Client
                  </h2>
                </div>
              </div>

              {!isDemoMode && clientsLoading ? (
                <div className="rounded-lg bg-slate-50 border border-slate-200/70 p-6 flex items-center justify-center gap-2 text-xs font-medium text-slate-500">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  Loading your client roster...
                </div>
              ) : displayedClients.length === 0 ? (
                <div className="rounded-lg bg-slate-50 border border-slate-200/70 p-5 flex flex-col items-center justify-center text-center gap-1.5">
                  <p className="text-sm font-semibold text-slate-900">
                    No saved clients yet
                  </p>
                  <p className="text-xs text-slate-500 max-w-sm">
                    Use <strong className="font-semibold text-slate-800">+ Add Client</strong> in
                    the top bar to verify GA4 and Search Console access and add a client
                    to your roster.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-[180px] overflow-y-auto pr-1">
                  {displayedClients.map((client) => {
                    const isSelected = client.id === selectedClientId;
                    const selectTile = () => {
                      if (isDemoMode) {
                        setSelectedDemoClientId(client.id);
                      } else {
                        setSelectedSavedClientId(client.id);
                      }
                    };
                    return (
                      <div
                        key={client.id}
                        role="button"
                        tabIndex={0}
                        onClick={selectTile}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            selectTile();
                          }
                        }}
                        className={`group relative rounded-lg px-3.5 py-2.5 text-left transition-all cursor-pointer border ${
                          isSelected
                            ? "border-indigo-500 ring-1 ring-indigo-500/20 bg-indigo-50/30 text-slate-900"
                            : "border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50/60"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                isSelected ? "bg-emerald-500" : "bg-slate-300"
                              }`}
                            />
                            <span className="truncate text-sm font-medium text-slate-900">
                              {client.name}
                            </span>
                          </div>

                          {!client.isDemo && (
                            <div className="flex items-center gap-0.5 shrink-0">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openEditClientModal(client);
                                }}
                                aria-label={`Edit ${client.name}`}
                                title="Edit client"
                                className="p-1 rounded-md opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer hover:bg-slate-200/70 text-slate-400 hover:text-slate-700"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleDeleteClient(client);
                                }}
                                aria-label={`Delete ${client.name}`}
                                title="Delete client"
                                className="p-1 rounded-md opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer hover:bg-rose-50 text-slate-400 hover:text-rose-600"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Rounding Tolerance & Date Range Selectors */}
            <div className="mt-4 pt-4 border-t border-slate-100 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-medium text-slate-700">Rounding Tolerance</p>
                  <p className="text-[11px] text-slate-500">
                    Acceptable variance before flagging a mismatch
                  </p>
                </div>
                <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 border border-slate-200/70">
                  {[1, 2, 3, 5].map((val) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setTolerance(val)}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium tabular-nums transition-all cursor-pointer ${
                        tolerance === val
                          ? "bg-white text-slate-900 shadow-xs"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      &plusmn;{val}%
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="text-xs font-medium text-slate-700">Date Range</p>
                      {isDemoMode && (
                        <span className="rounded-md bg-slate-100 border border-slate-200/70 px-2 py-0.5 text-[10px] font-medium text-slate-600">
                          Demo uses Q4 2026
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Reporting period for weekly, monthly, or QBR decks
                    </p>
                  </div>

                  <div
                    className={`inline-flex flex-wrap items-center p-0.5 rounded-lg bg-slate-100 border border-slate-200/70 ${
                      isDemoMode ? "opacity-60" : ""
                    }`}
                  >
                    {(
                      [
                        { key: "auto", label: "Auto" },
                        { key: "weekly", label: "Weekly" },
                        { key: "monthly", label: "Monthly" },
                        { key: "quarterly", label: "Quarterly" },
                        { key: "custom", label: "Custom" },
                      ] as const
                    ).map((option) => (
                      <button
                        key={option.key}
                        type="button"
                        disabled={isDemoMode}
                        onClick={() => {
                          setDateRangePreset(option.key);
                          if (
                            option.key === "custom" &&
                            !customStartDate &&
                            !customEndDate
                          ) {
                            const weeklyDefaults = resolvePresetDateRange("weekly");
                            setCustomStartDate(weeklyDefaults.startDate);
                            setCustomEndDate(weeklyDefaults.endDate);
                          }
                        }}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all ${
                          isDemoMode ? "cursor-not-allowed" : "cursor-pointer"
                        } ${
                          effectiveDatePreset === option.key
                            ? "bg-white text-slate-900 shadow-xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>

                {!isDemoMode && effectiveDatePreset === "custom" && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div>
                      <label
                        htmlFor="customStartDate"
                        className="block text-[11px] font-medium text-slate-600 mb-1"
                      >
                        Start Date
                      </label>
                      <input
                        id="customStartDate"
                        type="date"
                        value={customStartDate}
                        onChange={(e) => setCustomStartDate(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 font-mono tabular-nums text-xs font-medium text-slate-900 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="customEndDate"
                        className="block text-[11px] font-medium text-slate-600 mb-1"
                      >
                        End Date
                      </label>
                      <input
                        id="customEndDate"
                        type="date"
                        value={customEndDate}
                        onChange={(e) => setCustomEndDate(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 font-mono tabular-nums text-xs font-medium text-slate-900 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15"
                      />
                    </div>
                  </div>
                )}

                {!isDemoMode && effectiveDatePreset !== "auto" && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    {customDateError ? (
                      <span className="font-medium text-rose-600">
                        {customDateError}
                      </span>
                    ) : resolvedDateRange ? (
                      <span className="font-mono tabular-nums text-slate-500">
                        {resolvedDateRange.startDate} &rarr;{" "}
                        {resolvedDateRange.endDate}
                      </span>
                    ) : null}

                    {showGscLagNote && (
                      <span className="text-slate-500">
                        GSC data can lag 2&ndash;3 days; fresh data will be requested.
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Right Card: Deck Uploader & Primary Action */}
          <div className="lg:col-span-5 bg-white rounded-xl border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.04)] p-5 flex flex-col justify-between">
            <div>
              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                Step 02 &bull; Upload QBR Deck
              </p>
              <h2 className="text-lg font-semibold tracking-tight text-slate-900 mt-0.5 mb-4">
                Fact Check
              </h2>

              {/* Dropzone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  void handleFileSelection(e.dataTransfer.files?.[0]);
                }}
                onClick={() => fileInputRef.current?.click()}
                className={`rounded-xl border border-dashed p-5 transition-all cursor-pointer ${
                  isDragging
                    ? "border-indigo-500 bg-indigo-50/40"
                    : "border-slate-300 hover:border-indigo-400 bg-slate-50/50"
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,.pptx,.ppt"
                  className="hidden"
                  onChange={(e) => void handleFileSelection(e.target.files?.[0])}
                />

                {selectedFile ? (
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-lg bg-white border border-slate-200 flex items-center justify-center shrink-0 shadow-xs">
                        <FileText className="w-4 h-4 text-indigo-600" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-slate-900 truncate">
                          {selectedFile.name}
                        </p>
                        <p className="text-xs text-slate-500 tabular-nums">
                          {selectedFile.size} &bull; Click to replace (.pdf / .pptx)
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleClearDeck}
                      aria-label="Remove deck"
                      title="Remove deck"
                      className="p-1.5 rounded-lg bg-white border border-slate-200 hover:bg-rose-50 hover:border-rose-200 text-slate-400 hover:text-rose-600 transition-colors shrink-0 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-col items-center text-center py-2">
                    <Upload className="w-5 h-5 text-slate-500 mb-2" />
                    <p className="text-sm font-medium text-slate-900">
                      Drop QBR deck here
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Supports .PDF and .PPTX
                    </p>
                  </div>
                )}
              </div>

              {legacyPptWarning && (
                <div className="mt-3 px-3.5 py-2.5 rounded-lg bg-amber-50 border border-amber-200/80 text-amber-700 text-xs font-medium flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
                  Legacy .ppt detected. Please save as .pptx or export to .pdf first.
                </div>
              )}
            </div>

            {/* Bottom Action Bar */}
            <div className="mt-5 pt-4 border-t border-slate-100 flex items-center justify-between gap-4">
              <p className="text-xs font-medium text-slate-500">
                {isAuditing ? auditProgressText : "Cross-validate all slide claims"}
              </p>
              <button
                type="button"
                onClick={handleRunFactCheck}
                disabled={isAuditing}
                aria-label="Run Fact Check"
                className="inline-flex items-center gap-2 h-9 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-sm font-medium shadow-xs transition-all cursor-pointer shrink-0"
              >
                {isAuditing ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Running...</span>
                  </>
                ) : (
                  <>
                    <span>Run Fact Check</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </div>
          </div>
        </section>

        {/* ============================================================
            RESULTS SECTIONS (VISIBLE AFTER DEMO, FACT CHECK, OR HISTORY CLICK)
           ============================================================ */}
        {activeAudit && (
          <>
            {/* ============================================================
                SECTION 3: UNIFIED 3-COLUMN SUMMARY CARD
               ============================================================ */}
            <section className="bg-white rounded-xl border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.04)] p-5 sm:p-6">
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 lg:gap-0 lg:divide-x lg:divide-slate-200/80">
                {/* Left Section: Deck Accuracy Score */}
                <div className="flex flex-col justify-between lg:pr-6">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-slate-500">
                        Deck Accuracy Score
                      </p>
                      <p className="text-sm font-semibold text-slate-900 mt-0.5 truncate">
                        {activeAudit.clientName}
                      </p>
                    </div>
                    <span className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200/70 text-[11px] font-medium tabular-nums text-slate-600 shrink-0">
                      &plusmn;{tolerance}% tol.
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-4 mt-4">
                    <p className="text-4xl font-semibold tracking-tight tabular-nums text-slate-900 leading-none">
                      {stats.accuracy}%
                    </p>
                    <span className="inline-flex items-center px-2.5 py-1 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200/80 text-xs font-medium tabular-nums shrink-0">
                      {stats.matched} of {stats.total} verified
                    </span>
                  </div>
                </div>

                {/* Middle Section: Claims Breakdown (%) */}
                <div className="flex flex-col justify-between lg:px-6">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-medium text-slate-500">
                      Claims Breakdown
                    </p>
                    <span className="text-[11px] font-medium tabular-nums text-slate-400">
                      {stats.total} total
                    </span>
                  </div>

                  {/* Clean horizontal stacked bar */}
                  <div className="mt-3 w-full h-2.5 rounded-full bg-slate-100 overflow-hidden flex">
                    {stats.matchedPct > 0 && (
                      <div
                        className="h-full bg-emerald-500 transition-all duration-500"
                        style={{ width: `${stats.matchedPct}%` }}
                      />
                    )}
                    {stats.mismatchedPct > 0 && (
                      <div
                        className="h-full bg-rose-500 transition-all duration-500"
                        style={{ width: `${stats.mismatchedPct}%` }}
                      />
                    )}
                    {stats.unverifiedPct > 0 && (
                      <div
                        className="h-full bg-amber-500 transition-all duration-500"
                        style={{ width: `${stats.unverifiedPct}%` }}
                      />
                    )}
                  </div>

                  <div className="grid grid-cols-3 gap-2 mt-3.5">
                    {[
                      {
                        label: "Matched",
                        pct: stats.matchedPct,
                        dot: "bg-emerald-500",
                      },
                      {
                        label: "Mismatch",
                        pct: stats.mismatchedPct,
                        dot: "bg-rose-500",
                      },
                      {
                        label: "Flagged",
                        pct: stats.unverifiedPct,
                        dot: "bg-amber-500",
                      },
                    ].map((item) => (
                      <div
                        key={item.label}
                        className="rounded-lg bg-slate-50 border border-slate-200/60 px-2.5 py-2"
                      >
                        <div className="flex items-center gap-1.5">
                          <span className={`w-2 h-2 rounded-full ${item.dot}`} />
                          <span className="text-[11px] font-medium text-slate-500">
                            {item.label}
                          </span>
                        </div>
                        <p className="text-sm font-semibold tabular-nums text-slate-900 mt-1">
                          {item.pct}%
                        </p>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Right Section: Audit Scope & Grounding */}
                <div className="flex flex-col justify-between lg:pl-6">
                  <div>
                    <p className="text-xs font-medium text-slate-500">
                      Audit Scope &amp; Grounding
                    </p>
                    <div className="flex items-baseline gap-2 mt-1.5">
                      <span className="text-3xl font-semibold tracking-tight tabular-nums text-slate-900 leading-none">
                        {stats.total}
                      </span>
                      <span className="text-xs font-medium tabular-nums text-slate-500">
                        claims across {activeAudit.slidesScanned} slides
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 mt-4">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200/80 text-[11px] font-medium">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                      GA4 Data API
                    </span>
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200/80 text-[11px] font-medium">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                      Search Console
                    </span>
                    {activeAudit.claims.some((c) => c.source === "SHEET") && (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200/80 text-[11px] font-medium">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                        Master Sheet
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </section>

            {/* ============================================================
                SECTION 4: FACT-CHECKED QBR NARRATIVE CARD
               ============================================================ */}
            <section className="bg-white rounded-xl border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.04)] p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
                <div>
                  <h2 className="text-lg font-semibold tracking-tight text-slate-900">
                    Narrative
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Grounded strictly in verified GA4 &amp; GSC data &mdash; flagged
                    items are never stated as fact.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 border border-slate-200/70">
                    <button
                      type="button"
                      onClick={() => setNarrativeTab("verified")}
                      className={`h-8 px-3 rounded-md text-xs font-medium tabular-nums transition-all cursor-pointer ${
                        narrativeTab === "verified"
                          ? "bg-white text-slate-900 shadow-xs"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      Verified Facts ({narrativeContent.verifiedLines.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setNarrativeTab("warnings")}
                      className={`h-8 px-3 rounded-md text-xs font-medium tabular-nums transition-all cursor-pointer ${
                        narrativeTab === "warnings"
                          ? "bg-white text-slate-900 shadow-xs"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      Flagged Warnings ({narrativeContent.warningLines.length})
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={handleCopyNarrative}
                    className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-xs font-medium transition-colors cursor-pointer"
                  >
                    {copied ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {copied ? "Copied" : "Copy Narrative"}
                  </button>
                </div>
              </div>

              <div className="rounded-lg bg-slate-50 border border-slate-200/70 p-4 space-y-2.5">
                {narrativeTab === "verified" ? (
                  narrativeContent.verifiedLines.length > 0 ? (
                    narrativeContent.verifiedLines.map((line, idx) => (
                      <div key={idx} className="flex items-start gap-2.5">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                        <p className="text-sm text-slate-700 leading-relaxed tabular-nums">
                          {line}
                        </p>
                      </div>
                    ))
                  ) : (
                    <p className="text-sm text-slate-500">
                      No verified matches found at &plusmn;{tolerance}% tolerance.
                    </p>
                  )
                ) : narrativeContent.warningLines.length > 0 ? (
                  narrativeContent.warningLines.map((line, idx) => (
                    <div key={idx} className="flex items-start gap-2.5">
                      <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                      <p className="text-sm text-slate-700 leading-relaxed tabular-nums">
                        {line}
                      </p>
                    </div>
                  ))
                ) : (
                  <p className="text-sm text-emerald-700 font-medium">
                    Zero mismatches or unverified claims! This QBR deck is ready for the
                    client.
                  </p>
                )}
              </div>
            </section>

            {/* ============================================================
                SECTION 5: CLAIM-BY-CLAIM AUDIT REPORTS
               ============================================================ */}
            <section className="bg-white rounded-xl border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.04)] overflow-hidden">
              <div className="p-5 sm:p-6 border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-4">
                <h2 className="text-lg font-semibold tracking-tight text-slate-900">
                  Reports
                </h2>

                {/* Filter Pills */}
                <div className="inline-flex flex-wrap items-center gap-0.5 p-0.5 rounded-lg bg-slate-100 border border-slate-200/70">
                  {(
                    [
                      { key: "ALL", label: `All (${stats.total})` },
                      { key: "MATCH", label: `Match (${stats.matched})` },
                      { key: "MISMATCH", label: `Mismatch (${stats.mismatched})` },
                      {
                        key: "UNVERIFIED_FLAGGED",
                        label: `Unverified (${stats.unverified})`,
                      },
                    ] as const
                  ).map((pill) => (
                    <button
                      key={pill.key}
                      type="button"
                      onClick={() => setTableFilter(pill.key)}
                      className={`h-8 px-3 rounded-md text-xs font-medium tabular-nums transition-all cursor-pointer ${
                        tableFilter === pill.key
                          ? "bg-white text-slate-900 shadow-xs"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      {pill.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Column Headers (Desktop) */}
              <div className="hidden lg:grid lg:grid-cols-12 gap-4 px-6 py-2.5 bg-slate-50/80 border-b border-slate-200/70 text-xs font-medium uppercase tracking-wider text-slate-500">
                <div className="col-span-6">Slide &amp; Claim</div>
                <div className="col-span-2 text-right">Claimed</div>
                <div className="col-span-2 text-right">Actual API</div>
                <div className="col-span-1 text-right">Variance</div>
                <div className="col-span-1 text-right">Status</div>
              </div>

              {/* Compact Audit Rows */}
              <div className="divide-y divide-slate-100">
                {filteredClaims.map((claim) => {
                  const statusStyles =
                    claim.status === "MATCH"
                      ? "bg-emerald-50 text-emerald-700 border border-emerald-200/80"
                      : claim.status === "MISMATCH"
                      ? "bg-rose-50 text-rose-700 border border-rose-200/80"
                      : "bg-amber-50 text-amber-700 border border-amber-200/80";

                  const statusLabel =
                    claim.status === "MATCH"
                      ? "MATCH"
                      : claim.status === "MISMATCH"
                      ? "MISMATCH"
                      : "UNVERIFIED";

                  return (
                    <div
                      key={claim.id}
                      className="px-5 sm:px-6 py-3.5 hover:bg-slate-50/60 transition-colors grid grid-cols-1 lg:grid-cols-12 lg:items-center gap-3 lg:gap-4"
                    >
                      <div className="lg:col-span-6 flex items-start sm:items-center gap-3 min-w-0">
                        <span className="px-2 py-1 rounded-md bg-slate-100 text-slate-600 border border-slate-200/70 text-xs font-medium tabular-nums shrink-0">
                          {claim.slideNumbers.map((num) => `S${num}`).join(", ")}
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-slate-900">
                              {claim.metricLabel}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200/70 text-[10px] font-medium">
                              {claim.source}
                            </span>
                          </div>
                          <p className="text-xs text-slate-500 truncate mt-0.5 tabular-nums">
                            {claim.dateRange} &bull; &ldquo;{claim.rawClaimText}&rdquo;
                          </p>
                          {claim.note && (
                            <p className="text-[11px] font-medium text-amber-700 mt-0.5">
                              {claim.note}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="lg:col-span-2 flex items-center justify-between lg:justify-end">
                        <span className="text-[11px] font-medium text-slate-400 lg:hidden">
                          Claimed
                        </span>
                        <span className="text-sm font-semibold tabular-nums text-slate-900">
                          {formatMetricValue(claim.claimedValue, claim.unit)}
                        </span>
                      </div>

                      <div className="lg:col-span-2 flex items-center justify-between lg:justify-end">
                        <span className="text-[11px] font-medium text-slate-400 lg:hidden">
                          Actual API
                        </span>
                        <span className="text-sm font-semibold tabular-nums text-slate-900">
                          {formatMetricValue(claim.actualValue, claim.unit)}
                        </span>
                      </div>

                      <div className="lg:col-span-1 flex items-center justify-between lg:justify-end">
                        <span className="text-[11px] font-medium text-slate-400 lg:hidden">
                          Variance
                        </span>
                        <span
                          className={`text-xs font-semibold tabular-nums ${
                            claim.status === "MISMATCH"
                              ? "text-rose-600"
                              : claim.status === "MATCH"
                              ? "text-emerald-600"
                              : "text-slate-400"
                          }`}
                        >
                          {claim.diffPercent !== null
                            ? `${
                                claim.diffPercent > 0 ? "+" : ""
                              }${claim.diffPercent.toFixed(1)}%`
                            : "N/A"}
                        </span>
                      </div>

                      <div className="lg:col-span-1 flex items-center justify-end">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium ${statusStyles}`}
                        >
                          {claim.status === "MATCH" && (
                            <CheckCircle2 className="w-3 h-3" />
                          )}
                          {claim.status === "MISMATCH" && (
                            <XCircle className="w-3 h-3" />
                          )}
                          {claim.status === "UNVERIFIED_FLAGGED" && (
                            <AlertTriangle className="w-3 h-3" />
                          )}
                          {statusLabel}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          </>
        )}

        {/* ============================================================
            SECTION 6: RECENT AUDITS HISTORY STRIP (LOGGED-IN ONLY)
           ============================================================ */}
        {Boolean(user) && displayedAudits.length > 0 && (
          <section className="bg-white rounded-xl border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.04)] p-5 sm:p-6">
            <div className="flex items-center justify-between gap-4 mb-4">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-slate-500" />
                <h2 className="text-lg font-semibold tracking-tight text-slate-900">
                  Recent Audits
                </h2>
              </div>
              <span className="text-xs font-medium text-slate-400">History</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
              {displayedAudits.map((audit) => {
                const evalList = audit.claims.map((c) => evaluateClaim(c, tolerance));
                const matchedCount = evalList.filter((c) => c.status === "MATCH").length;
                const score =
                  evalList.length > 0
                    ? Math.round((matchedCount / evalList.length) * 100)
                    : 0;
                const isSelected = audit.id === activeAuditId;

                return (
                  <button
                    key={audit.id}
                    type="button"
                    onClick={() => handleSelectHistoryAudit(audit)}
                    className={`text-left p-4 rounded-xl transition-all cursor-pointer border ${
                      isSelected
                        ? "border-indigo-500 ring-1 ring-indigo-500/20 bg-indigo-50/30"
                        : "border-slate-200 bg-white hover:border-slate-300"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-slate-500 truncate">
                        {audit.clientName}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-md text-[11px] font-medium tabular-nums ${
                          score >= 80
                            ? "bg-emerald-50 text-emerald-700 border border-emerald-200/80"
                            : score >= 60
                            ? "bg-amber-50 text-amber-700 border border-amber-200/80"
                            : "bg-rose-50 text-rose-700 border border-rose-200/80"
                        }`}
                      >
                        {score}% Match
                      </span>
                    </div>
                    <p className="text-sm font-semibold text-slate-900 truncate mt-2">
                      {audit.deckName}
                    </p>
                    <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                      {audit.createdAt} &bull; {audit.claims.length} claims
                    </p>
                  </button>
                );
              })}
            </div>
          </section>
        )}
      </div>

      {/* "+ Add / Edit Client" Verification & Save Modal */}
      {isAddClientOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/25 backdrop-blur-[2px] p-4">
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-xl bg-white border border-slate-200 p-6 text-slate-900 shadow-xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                  Saved Roster &bull; Live Check
                </p>
                <h2 className="mt-1 text-xl font-semibold tracking-tight text-slate-900">
                  {editingClientId ? "Edit Client" : "Add Client"}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setIsAddClientOpen(false)}
                aria-label="Close Add Client modal"
                className="rounded-lg bg-slate-100 hover:bg-slate-200 p-1.5 text-slate-500 hover:text-slate-900 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={(e) => void handleVerifyAndSaveClient(e)}
              className="mt-5 space-y-4"
            >
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Client Name <span className="text-rose-600">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={modalClientName}
                  onChange={(e) => setModalClientName(e.target.value)}
                  placeholder="e.g. Acme Retail"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-white border border-slate-300 text-slate-900 text-sm font-medium placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 transition-all"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  GA4 Property ID
                </label>
                <input
                  type="text"
                  value={modalGa4Id}
                  onChange={(e) => {
                    setModalGa4Id(e.target.value);
                    setModalGa4Status(null);
                  }}
                  placeholder="e.g. 418920345"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-white border border-slate-300 font-mono text-slate-900 text-sm placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 transition-all"
                />
                {modalGa4Status && <ConnectionStatusPill result={modalGa4Status} />}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Search Console Site URL
                </label>
                <input
                  type="text"
                  value={modalGscUrl}
                  onChange={(e) => {
                    setModalGscUrl(e.target.value);
                    setModalGscStatus(null);
                  }}
                  placeholder="e.g. sc-domain:client.com"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-white border border-slate-300 font-mono text-slate-900 text-sm placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 transition-all"
                />
                {modalGscStatus && <ConnectionStatusPill result={modalGscStatus} />}
              </div>

              <div>
                <label
                  htmlFor="add-client-brand-regex"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Brand Regex (Optional &mdash; GSC)
                </label>
                <input
                  id="add-client-brand-regex"
                  type="text"
                  value={modalBrandRegex}
                  onChange={(e) => {
                    setModalBrandRegex(e.target.value);
                    if (modalBrandRegexError) {
                      setModalBrandRegexError(null);
                    }
                  }}
                  placeholder="e.g. acme|acme retail|acmeretail"
                  aria-invalid={modalBrandRegexError ? "true" : "false"}
                  className={`w-full px-3.5 py-2.5 rounded-lg bg-white border font-mono text-slate-900 text-sm placeholder:text-slate-400 focus:outline-none focus:ring-2 transition-all ${
                    modalBrandRegexError
                      ? "border-rose-500 focus:border-rose-500 focus:ring-rose-500/15"
                      : "border-slate-300 focus:border-indigo-500 focus:ring-indigo-500/15"
                  }`}
                />
                {modalBrandRegexError ? (
                  <p className="mt-1.5 text-xs font-medium text-rose-600">
                    {modalBrandRegexError}
                  </p>
                ) : (
                  <p className="mt-1.5 text-xs text-slate-500">
                    Used to filter Branded vs. Non-Branded queries in GSC. Leave blank
                    to auto-match the Client Name.
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="add-client-sheet-tab"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Master Sheet Tab Name (Optional)
                </label>
                <input
                  id="add-client-sheet-tab"
                  type="text"
                  value={modalSheetTabName}
                  onChange={(e) => setModalSheetTabName(e.target.value)}
                  placeholder="e.g. Banyan Nation (defaults to Client Name)"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-white border border-slate-300 text-slate-900 text-sm placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 transition-all"
                />
              </div>

              <div>
                <label
                  htmlFor="add-client-portal-emails"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Client Portal Emails (Optional)
                </label>
                <input
                  id="add-client-portal-emails"
                  type="text"
                  value={modalClientEmails}
                  onChange={(e) => setModalClientEmails(e.target.value)}
                  placeholder="e.g. founder@client.com, marketing@client.com"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-white border border-slate-300 text-slate-900 text-sm placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 transition-all"
                />
                <p className="mt-1.5 text-xs text-slate-500">
                  Clients signing into /client with these emails will load this report
                  automatically.
                </p>
              </div>

              <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
                <div>
                  {editingClientId &&
                    (!confirmDeleteInModal ? (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteInModal(true)}
                        className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-rose-50 hover:bg-rose-100 border border-rose-200/80 text-xs font-medium text-rose-700 transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Delete Client
                      </button>
                    ) : (
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            const target = savedClients.find(
                              (c) => c.id === editingClientId
                            );
                            if (target) {
                              void handleDeleteClient(target);
                            }
                            setIsAddClientOpen(false);
                          }}
                          className="h-9 px-3.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-xs font-medium text-white transition-colors cursor-pointer"
                        >
                          Confirm Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteInModal(false)}
                          className="h-9 px-3 rounded-lg bg-white border border-slate-200 text-xs font-medium text-slate-600 cursor-pointer"
                        >
                          Keep
                        </button>
                      </div>
                    ))}
                </div>

                <div className="flex items-center gap-2.5 ml-auto">
                  <button
                    type="button"
                    onClick={() => setIsAddClientOpen(false)}
                    className="h-9 px-3.5 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-xs font-medium transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isVerifyingModal}
                    className="inline-flex items-center gap-2 h-9 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-xs sm:text-sm font-medium text-white shadow-xs transition-all cursor-pointer"
                  >
                    {isVerifyingModal && (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    )}
                    {isVerifyingModal
                      ? "Testing Connection..."
                      : editingClientId
                      ? "Verify & Update Client"
                      : "Verify & Save Client"}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* "Data Connectors & Settings" Modal */}
      {isSettingsOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/25 backdrop-blur-[2px] p-4">
          <div className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-xl bg-white border border-slate-200 p-6 text-slate-900 shadow-xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                  Integrations &bull; DataSure Engine
                </p>
                <h2 className="mt-1 text-xl font-semibold tracking-tight text-slate-900">
                  Data Connectors
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setIsSettingsOpen(false)}
                aria-label="Close Data Connectors modal"
                className="rounded-lg bg-slate-100 hover:bg-slate-200 p-1.5 text-slate-500 hover:text-slate-900 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-5 space-y-5">
              {/* Active Connections (Live) */}
              <div>
                <p className="text-xs font-medium uppercase tracking-wider text-slate-500 mb-2.5">
                  Active Connections (Live)
                </p>
                <div className="space-y-2">
                  {[
                    {
                      name: "Google Analytics 4 (Data API v1)",
                      subtitle: "Users, sessions, engagement & key events",
                      badge: "Connected",
                    },
                    {
                      name: "Google Search Console (API v3)",
                      subtitle: "Clicks, impressions, CTR, position & branded split",
                      badge: "Connected",
                    },
                    {
                      name: "Master Google Sheet (SEO & Speed Bridge)",
                      subtitle:
                        "Currently supplying Keyword Rankings, Authority & Page Speed metrics",
                      badge: "Active Fallback",
                    },
                  ].map((item) => (
                    <div
                      key={item.name}
                      className="flex items-center justify-between gap-3 rounded-lg bg-slate-50 border border-slate-200/80 p-3.5"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium text-slate-900">
                            {item.name}
                          </span>
                          <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200/80 text-[10px] font-medium">
                            {item.badge}
                          </span>
                        </div>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {item.subtitle}
                        </p>
                      </div>

                      <div
                        aria-hidden="true"
                        className="w-10 h-5 rounded-full bg-emerald-500 p-0.5 flex items-center justify-end shrink-0"
                      >
                        <span className="w-4 h-4 rounded-full bg-white shadow-xs" />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Enterprise SEO Connectors (Locked Showcase) */}
              <div>
                <p className="text-xs font-medium uppercase tracking-wider text-slate-500 mb-2.5">
                  Enterprise SEO Connectors
                </p>
                <div className="space-y-2">
                  {[
                    {
                      name: "Ahrefs API v3",
                      subtitle: "Referring Domains, Backlinks & Domain Rating",
                    },
                    {
                      name: "Semrush API",
                      subtitle: "Keyword Ranking Buckets (Pos 1 – Top 20)",
                    },
                    {
                      name: "Moz Links API",
                      subtitle: "Domain Authority (DA) & Outreach Signals",
                    },
                  ].map((item) => (
                    <div
                      key={item.name}
                      className="flex items-center justify-between gap-3 rounded-lg bg-slate-50/60 border border-slate-200/70 p-3.5 opacity-80"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium text-slate-700">
                            {item.name}
                          </span>
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200/70 text-[10px] font-medium">
                            <Lock className="w-2.5 h-2.5" />
                            API Access Required
                          </span>
                        </div>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {item.subtitle}
                        </p>
                      </div>

                      <div
                        title="Upgrade to direct paid API keys to automatically replace the Master Sheet bridge."
                        className="w-10 h-5 rounded-full bg-slate-200 p-0.5 flex items-center justify-start shrink-0 cursor-not-allowed"
                      >
                        <span className="w-4 h-4 rounded-full bg-white shadow-xs flex items-center justify-center">
                          <Lock className="w-2.5 h-2.5 text-slate-400" />
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
                <p className="mt-3 text-xs text-slate-500">
                  Upgrade to direct paid API keys to automatically replace the Master
                  Sheet bridge.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
