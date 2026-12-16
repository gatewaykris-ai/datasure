"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { User, onAuthStateChanged } from "firebase/auth";
import {
  AlertCircle,
  BarChart3,
  Globe,
  LogIn,
  LogOut,
  MousePointerClick,
  Pencil,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Target,
  TrendingUp,
  Users,
} from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  ClientReportResponse,
} from "@/app/api/client-report/route";
import { validateBrandRegex } from "@/lib/brand-regex";
import {
  isWithinLastThreeDays,
  resolvePresetDateRange,
} from "@/lib/date-ranges";
import {
  getFirebaseAuth,
  getStoredGoogleAccessToken,
  isFirebaseConfigured,
  signInWithGoogle,
  signOutFromGoogle,
} from "@/lib/firebase";
import {
  fetchClientProfile,
  findAssignedClientByEmail,
  saveClientProfile,
} from "@/lib/firestore-clients";

type ClientDatePreset = "weekly" | "monthly" | "quarterly" | "custom";

interface ActiveClientConfig {
  name: string;
  ga4PropertyId: string;
  gscSiteUrl: string;
  brandRegex?: string;
  sheetTabName?: string;
  source: "assigned" | "self";
}

function formatCount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return value.toLocaleString();
}

function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return `${value.toFixed(2).replace(/\.00$/, "")}%`;
}

function formatPosition(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return `#${value.toFixed(1)}`;
}

function formatCompactAxis(value: number): string {
  if (!Number.isFinite(value)) return "0";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(Math.round(value));
}

function DeltaBadge({
  current,
  previous,
  invertPolarity = false,
}: {
  current: number | null | undefined;
  previous: number | null | undefined;
  invertPolarity?: boolean;
}) {
  if (
    current === null ||
    current === undefined ||
    previous === null ||
    previous === undefined ||
    !Number.isFinite(current) ||
    !Number.isFinite(previous) ||
    previous === 0
  ) {
    return null;
  }

  const pct = ((current - previous) / Math.abs(previous)) * 100;
  if (!Number.isFinite(pct)) return null;

  const roundedRaw = Math.round(pct * 10) / 10;
  const rounded = Object.is(roundedRaw, -0) || Math.abs(roundedRaw) < 0.05 ? 0 : roundedRaw;

  if (rounded === 0) {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200/70 text-[11px] font-medium tabular-nums">
        0.0%
      </span>
    );
  }

  const isGood = invertPolarity ? rounded < 0 : rounded > 0;
  const label = `${rounded > 0 ? "+" : ""}${rounded.toFixed(1)}%`;

  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium tabular-nums ${
        isGood
          ? "bg-emerald-50 text-emerald-700 border border-emerald-200/80"
          : "bg-rose-50 text-rose-700 border border-rose-200/80"
      }`}
    >
      {label}
    </span>
  );
}

function SpeedGauge({
  label,
  score,
  prevScore,
}: {
  label: string;
  score: number | null;
  prevScore: number | null | undefined;
}) {
  const clamped = score !== null && Number.isFinite(score) ? Math.max(0, Math.min(100, Math.round(score))) : null;
  const radius = 38;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset =
    clamped !== null ? circumference - (clamped / 100) * circumference : circumference;

  const tone =
    clamped === null
      ? { stroke: "#cbd5e1", text: "text-slate-400", badge: "bg-slate-100 text-slate-600 border-slate-200", status: "No data" }
      : clamped >= 90
      ? { stroke: "#10b981", text: "text-emerald-700", badge: "bg-emerald-50 text-emerald-700 border-emerald-200/80", status: "Fast" }
      : clamped >= 50
      ? { stroke: "#f59e0b", text: "text-amber-700", badge: "bg-amber-50 text-amber-700 border-amber-200/80", status: "Needs Work" }
      : { stroke: "#f43f5e", text: "text-rose-700", badge: "bg-rose-50 text-rose-700 border-rose-200/80", status: "Slow" };

  return (
    <div className="rounded-xl bg-slate-50/70 border border-slate-200/80 p-4 flex items-center gap-4">
      <div className="relative w-24 h-24 shrink-0 flex items-center justify-center">
        <svg className="w-24 h-24 -rotate-90" viewBox="0 0 96 96">
          <circle
            cx="48"
            cy="48"
            r={radius}
            fill="none"
            stroke="#e2e8f0"
            strokeWidth="8"
          />
          <circle
            cx="48"
            cy="48"
            r={radius}
            fill="none"
            stroke={tone.stroke}
            strokeWidth="8"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={strokeDashoffset}
            className="transition-all duration-500"
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className={`text-xl font-semibold tabular-nums tracking-tight ${tone.text}`}>
            {clamped !== null ? clamped : "—"}
          </span>
          <span className="text-[10px] font-medium text-slate-400 tabular-nums">/ 100</span>
        </div>
      </div>

      <div className="min-w-0 flex-1 space-y-1.5">
        <p className="text-xs font-semibold text-slate-900">{label}</p>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-medium ${tone.badge}`}>
            {tone.status}
          </span>
          <DeltaBadge current={score} previous={prevScore} />
        </div>
        {prevScore !== null && prevScore !== undefined && (
          <p className="text-[11px] text-slate-500 tabular-nums">
            prev {Math.round(prevScore)} / 100
          </p>
        )}
      </div>
    </div>
  );
}

function formatCurrentRangeLabel(
  startDate: string,
  endDate: string,
  preset: ClientDatePreset
): string {
  if (!startDate || !endDate) return "Current period";
  const [y, m] = startDate.split("-").map(Number);
  if (preset === "monthly") {
    const dt = new Date(Date.UTC(y, m - 1, 1));
    return dt.toLocaleString("en-US", {
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    });
  }
  if (preset === "quarterly") {
    const q = Math.floor((m - 1) / 3) + 1;
    return `Q${q} ${y}`;
  }
  return `${startDate} → ${endDate}`;
}

function renderBoldSegments(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-slate-900">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function SectionSkeleton({ cards = 4 }: { cards?: number }) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5 animate-pulse">
      {Array.from({ length: cards }).map((_, idx) => (
        <div key={idx} className="rounded-xl bg-slate-50 border border-slate-200/70 p-4 space-y-2.5">
          <div className="h-3 w-24 rounded bg-slate-200" />
          <div className="h-7 w-16 rounded bg-slate-200/80" />
        </div>
      ))}
    </div>
  );
}

export default function ClientPortalPage() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(() => !isFirebaseConfigured());
  const [isClientMounted, setIsClientMounted] = useState(false);
  const [googleAccessToken, setGoogleAccessToken] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [resolvingClient, setResolvingClient] = useState(false);
  const [clientConfig, setClientConfig] = useState<ActiveClientConfig | null>(null);
  const [isEditingSetup, setIsEditingSetup] = useState(false);

  // One-time self-setup form state
  const [setupName, setSetupName] = useState("");
  const [setupGa4Id, setSetupGa4Id] = useState("");
  const [setupGscUrl, setSetupGscUrl] = useState("");
  const [setupBrandRegex, setSetupBrandRegex] = useState("");
  const [setupGa4Error, setSetupGa4Error] = useState<string | null>(null);
  const [setupRegexError, setSetupRegexError] = useState<string | null>(null);
  const [setupGeneralError, setSetupGeneralError] = useState<string | null>(null);
  const [savingSetup, setSavingSetup] = useState(false);

  // Date range & live report state
  const [datePreset, setDatePreset] = useState<ClientDatePreset>("monthly");
  const [customStartDate, setCustomStartDate] = useState("");
  const [customEndDate, setCustomEndDate] = useState("");
  const [report, setReport] = useState<ClientReportResponse | null>(null);
  const [loadingReport, setLoadingReport] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);

  // AI Performance Highlights state
  const [highlights, setHighlights] = useState<string[] | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const summaryAbortRef = useRef<AbortController | null>(null);
  const summarySeqRef = useRef(0);

  const resolvedRange = useMemo(() => {
    if (!isClientMounted) {
      return { startDate: "", endDate: "" };
    }
    if (datePreset === "custom") {
      return {
        startDate: customStartDate.trim(),
        endDate: customEndDate.trim(),
      };
    }
    return resolvePresetDateRange(datePreset);
  }, [isClientMounted, datePreset, customStartDate, customEndDate]);

  const customDateError = useMemo(() => {
    if (datePreset !== "custom") return null;
    if (!customStartDate.trim() || !customEndDate.trim()) {
      return "Select both a Start Date and End Date.";
    }
    if (customStartDate > customEndDate) {
      return "Start Date must be on or before End Date.";
    }
    return null;
  }, [datePreset, customStartDate, customEndDate]);

  const showGscLagNote = useMemo(() => {
    if (!isClientMounted || !resolvedRange.endDate || customDateError) return false;
    return isWithinLastThreeDays(resolvedRange.endDate);
  }, [isClientMounted, resolvedRange.endDate, customDateError]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setIsClientMounted(true);
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  const resolveClientForUser = useCallback(async (firebaseUser: User) => {
    setResolvingClient(true);
    try {
      if (firebaseUser.email) {
        const { client: assigned } = await findAssignedClientByEmail(
          firebaseUser.email
        );
        if (assigned) {
          setClientConfig({
            name: assigned.name,
            ga4PropertyId: assigned.ga4PropertyId,
            gscSiteUrl: assigned.gscSiteUrl,
            brandRegex: assigned.brandRegex,
            sheetTabName: assigned.sheetTabName,
            source: "assigned",
          });
          setIsEditingSetup(false);
          return;
        }
      }

      const { profile } = await fetchClientProfile(firebaseUser.uid);
      if (profile) {
        setClientConfig({
          name: profile.name,
          ga4PropertyId: profile.ga4PropertyId,
          gscSiteUrl: profile.gscSiteUrl,
          brandRegex: profile.brandRegex,
          sheetTabName: profile.sheetTabName,
          source: "self",
        });
        setIsEditingSetup(false);
        return;
      }

      setClientConfig(null);
      setIsEditingSetup(false);
    } finally {
      setResolvingClient(false);
    }
  }, []);

  useEffect(() => {
    if (!isFirebaseConfigured()) {
      return;
    }

    const auth = getFirebaseAuth();
    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);
      if (!firebaseUser) {
        setGoogleAccessToken(null);
        setClientConfig(null);
        setReport(null);
        setReportError(null);
        setHighlights(null);
        setSummaryError(null);
      } else {
        setGoogleAccessToken(getStoredGoogleAccessToken());
        void resolveClientForUser(firebaseUser);
      }
    });

    return () => unsubscribe();
  }, [resolveClientForUser]);

  const fetchAiSummary = useCallback(
    async (
      reportData: ClientReportResponse,
      currentRangeLabel: string,
      clientName: string
    ) => {
      if (!reportData.ga4 && !reportData.gsc && !reportData.sheet) {
        setHighlights(null);
        setSummaryError(null);
        return;
      }

      if (summaryAbortRef.current) {
        summaryAbortRef.current.abort();
      }
      const controller = new AbortController();
      summaryAbortRef.current = controller;
      const reqSeq = ++summarySeqRef.current;

      setLoadingSummary(true);
      setSummaryError(null);

      try {
        const res = await fetch("/api/client-summary", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            clientName,
            currentRangeLabel,
            previousRangeLabel: reportData.previousRange?.label ?? "Previous period",
            ga4: reportData.ga4,
            gsc: reportData.gsc,
            sheet: reportData.sheet,
            previous: reportData.previous,
          }),
        });

        if (reqSeq !== summarySeqRef.current) return;

        const data = (await res.json()) as {
          highlights?: string[];
          error?: string;
        };
        if (!res.ok || !Array.isArray(data.highlights) || data.highlights.length === 0) {
          setSummaryError(data.error || "Highlights temporarily unavailable");
          setHighlights(null);
          return;
        }

        setHighlights(data.highlights.slice(0, 3));
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        if (reqSeq !== summarySeqRef.current) return;
        setSummaryError("Highlights temporarily unavailable");
        setHighlights(null);
      } finally {
        if (reqSeq === summarySeqRef.current) {
          setLoadingSummary(false);
        }
      }
    },
    []
  );

  const fetchLiveReport = useCallback(async () => {
    if (!clientConfig || !googleAccessToken) return;
    if (customDateError || !resolvedRange.startDate || !resolvedRange.endDate) {
      return;
    }

    if (summaryAbortRef.current) {
      summaryAbortRef.current.abort();
    }
    summarySeqRef.current += 1;
    setHighlights(null);
    setSummaryError(null);
    setLoadingReport(true);
    setReportError(null);

    try {
      const response = await fetch("/api/client-report", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${googleAccessToken}`,
        },
        body: JSON.stringify({
          ga4PropertyId: clientConfig.ga4PropertyId,
          gscSiteUrl: clientConfig.gscSiteUrl,
          brandRegex: clientConfig.brandRegex ?? "",
          sheetTabName: clientConfig.sheetTabName ?? clientConfig.name,
          clientName: clientConfig.name,
          startDate: resolvedRange.startDate,
          endDate: resolvedRange.endDate,
          rangePreset: datePreset,
        }),
      });

      const data = (await response.json()) as ClientReportResponse & { error?: string };
      if (!response.ok) {
        setReportError(data.error || `Failed to load report (HTTP ${response.status}).`);
        return;
      }

      setReport(data);
      const currentLabel = formatCurrentRangeLabel(
        resolvedRange.startDate,
        resolvedRange.endDate,
        datePreset
      );
      void fetchAiSummary(data, currentLabel, clientConfig.name);
    } catch (error) {
      setReportError(
        error instanceof Error ? error.message : "Failed to load live report."
      );
    } finally {
      setLoadingReport(false);
    }
  }, [
    clientConfig,
    googleAccessToken,
    customDateError,
    resolvedRange,
    datePreset,
    fetchAiSummary,
  ]);

  useEffect(() => {
    if (user && clientConfig && googleAccessToken && !isEditingSetup) {
      const timer = setTimeout(() => {
        void fetchLiveReport();
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [user, clientConfig, googleAccessToken, isEditingSetup, fetchLiveReport]);

  const handleSignIn = async () => {
    setAuthLoading(true);
    setAuthError(null);
    try {
      const result = await signInWithGoogle();
      setUser(result.user);
      setGoogleAccessToken(result.accessToken);
    } catch (error) {
      setAuthError(
        error instanceof Error ? error.message : "Google Sign-In failed."
      );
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
      setClientConfig(null);
      setReport(null);
      setReportError(null);
    } finally {
      setAuthLoading(false);
    }
  };

  const openEditSetup = () => {
    if (!clientConfig || clientConfig.source !== "self") return;
    setSetupName(clientConfig.name);
    setSetupGa4Id(clientConfig.ga4PropertyId);
    setSetupGscUrl(clientConfig.gscSiteUrl);
    setSetupBrandRegex(clientConfig.brandRegex ?? "");
    setSetupGa4Error(null);
    setSetupRegexError(null);
    setSetupGeneralError(null);
    setIsEditingSetup(true);
  };

  const handleSaveSelfSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;

    const cleanName = setupName.trim();
    const cleanGa4 = setupGa4Id.trim();
    const cleanGsc = setupGscUrl.trim();
    const cleanRegex = setupBrandRegex.trim();

    setSetupGa4Error(null);
    setSetupRegexError(null);
    setSetupGeneralError(null);

    if (!cleanName) {
      setSetupGeneralError("Client Name is required.");
      return;
    }

    if (cleanGa4) {
      if (/^G-/i.test(cleanGa4)) {
        setSetupGa4Error(
          "You pasted a GA4 Measurement ID (G-...). Please enter your numeric GA4 Property ID instead (e.g. 418920345)."
        );
        return;
      }
      if (!/^\d+$/.test(cleanGa4)) {
        setSetupGa4Error(
          "GA4 Property ID must be numeric digits only (e.g. 418920345)."
        );
        return;
      }
    }

    if (!cleanGa4 && !cleanGsc) {
      setSetupGeneralError(
        "Enter at least a numeric GA4 Property ID or a Search Console Site URL."
      );
      return;
    }

    if (cleanRegex) {
      const regexCheck = validateBrandRegex(cleanRegex);
      if (!regexCheck.valid) {
        setSetupRegexError(regexCheck.error ?? "Invalid regular expression.");
        return;
      }
    }

    setSavingSetup(true);
    try {
      const { profile, error } = await saveClientProfile(user.uid, {
        name: cleanName,
        ga4PropertyId: cleanGa4,
        gscSiteUrl: cleanGsc,
        brandRegex: cleanRegex || undefined,
      });

      if (!profile || error) {
        setSetupGeneralError(error || "Failed to save setup.");
        return;
      }

      setClientConfig({
        name: profile.name,
        ga4PropertyId: profile.ga4PropertyId,
        gscSiteUrl: profile.gscSiteUrl,
        brandRegex: profile.brandRegex,
        sheetTabName: profile.sheetTabName,
        source: "self",
      });
      setIsEditingSetup(false);
    } finally {
      setSavingSetup(false);
    }
  };

  // Signed-out state
  if (!authReady || !user) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col justify-between">
        <header className="sticky top-0 z-30 h-14 bg-white/90 backdrop-blur-md border-b border-slate-200">
          <div className="max-w-6xl h-full mx-auto px-4 sm:px-6 flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center shadow-xs">
              <ShieldCheck className="w-4 h-4 text-white" />
            </div>
            <span className="text-base font-semibold tracking-tight text-slate-900">
              DataSure
            </span>
            <span className="text-slate-300">/</span>
            <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200/70 text-xs font-medium">
              Client Portal
            </span>
          </div>
        </header>

        <main className="max-w-md w-full mx-auto px-4 my-auto py-12">
          <div className="bg-white rounded-xl border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.04)] p-6 sm:p-8">
            <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
              DataSure &bull; Client Performance Portal
            </p>
            <h1 className="mt-1.5 text-2xl font-semibold tracking-tight text-slate-900">
              Live SEO &amp; Analytics Report
            </h1>
            <p className="mt-2.5 text-sm text-slate-600 leading-relaxed">
              Sign in with the Google account that has Viewer access to your GA4 and
              Search Console properties.
            </p>

            {authError && (
              <div className="mt-4 rounded-lg bg-rose-50 border border-rose-200/80 px-3.5 py-2.5 text-xs font-medium text-rose-700">
                {authError}
              </div>
            )}

            <button
              type="button"
              onClick={() => void handleSignIn()}
              disabled={authLoading || !authReady}
              className="mt-6 w-full inline-flex items-center justify-center gap-2 h-10 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-sm font-medium text-white shadow-xs transition-all cursor-pointer"
            >
              <LogIn className="w-4 h-4" />
              {authLoading ? "Signing in..." : "Sign in with Google"}
            </button>
          </div>
        </main>

        <footer className="border-t border-slate-200/80 bg-white/60">
          <div className="max-w-6xl w-full mx-auto px-4 sm:px-6 py-4 flex items-center justify-between text-xs font-medium text-slate-500">
            <span>DataSure</span>
            <span>Live GA4 &bull; Search Console &bull; Master Sheet</span>
          </div>
        </footer>
      </div>
    );
  }

  // Resolving assigned client / self-setup profile
  if (resolvingClient) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-900 flex items-center justify-center px-4">
        <div className="flex items-center gap-2.5 text-sm font-medium text-slate-600">
          <RefreshCw className="w-4 h-4 animate-spin text-indigo-600" />
          Loading your client workspace...
        </div>
      </div>
    );
  }

  // One-time self-setup (or Edit Setup for self-setup users)
  if (!clientConfig || isEditingSetup) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-900">
        <header className="sticky top-0 z-30 h-14 bg-white/90 backdrop-blur-md border-b border-slate-200">
          <div className="max-w-6xl h-full mx-auto px-4 sm:px-6 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center shadow-xs">
                <ShieldCheck className="w-4 h-4 text-white" />
              </div>
              <span className="text-base font-semibold tracking-tight text-slate-900">
                DataSure
              </span>
              <span className="text-slate-300">/</span>
              <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200/70 text-xs font-medium">
                Client Portal
              </span>
            </div>

            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-xs font-medium text-slate-700 transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </header>

        <div className="max-w-lg mx-auto px-4 py-10">
          <section className="bg-white text-slate-900 rounded-xl border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.04)] p-6 sm:p-8">
            <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
              {isEditingSetup ? "Update Configuration" : "One-Time Setup"}
            </p>
            <h1 className="mt-1 text-xl font-semibold tracking-tight text-slate-900">
              Connect Your Analytics Properties
            </h1>
            <p className="mt-1.5 text-xs sm:text-sm text-slate-600">
              Signed in as <strong className="font-semibold text-slate-900">{user.email}</strong>. Save
              your property IDs once to load your live performance dashboard.
            </p>

            <form onSubmit={(e) => void handleSaveSelfSetup(e)} className="mt-5 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Client Name <span className="text-rose-600">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={setupName}
                  onChange={(e) => setSetupName(e.target.value)}
                  placeholder="e.g. Acme Retail"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-white border border-slate-300 text-slate-900 text-sm font-medium placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  GA4 Property ID
                </label>
                <input
                  type="text"
                  value={setupGa4Id}
                  onChange={(e) => {
                    setSetupGa4Id(e.target.value);
                    setSetupGa4Error(null);
                  }}
                  placeholder="e.g. 418920345 (numeric only)"
                  className={`w-full px-3.5 py-2.5 rounded-lg bg-white border font-mono text-slate-900 text-sm placeholder:text-slate-400 focus:outline-none focus:ring-2 ${
                    setupGa4Error
                      ? "border-rose-500 focus:border-rose-500 focus:ring-rose-500/15"
                      : "border-slate-300 focus:border-indigo-500 focus:ring-indigo-500/15"
                  }`}
                />
                {setupGa4Error && (
                  <p className="mt-1.5 text-xs font-medium text-rose-600">
                    {setupGa4Error}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Search Console Site URL
                </label>
                <input
                  type="text"
                  value={setupGscUrl}
                  onChange={(e) => setSetupGscUrl(e.target.value)}
                  placeholder="e.g. sc-domain:client.com or https://client.com/"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-white border border-slate-300 font-mono text-slate-900 text-sm placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Brand Regex (Optional)
                </label>
                <input
                  type="text"
                  value={setupBrandRegex}
                  onChange={(e) => {
                    setSetupBrandRegex(e.target.value);
                    setSetupRegexError(null);
                  }}
                  placeholder="e.g. acme|acme retail|acmeretail"
                  className={`w-full px-3.5 py-2.5 rounded-lg bg-white border font-mono text-slate-900 text-sm placeholder:text-slate-400 focus:outline-none focus:ring-2 ${
                    setupRegexError
                      ? "border-rose-500 focus:border-rose-500 focus:ring-rose-500/15"
                      : "border-slate-300 focus:border-indigo-500 focus:ring-indigo-500/15"
                  }`}
                />
                {setupRegexError && (
                  <p className="mt-1.5 text-xs font-medium text-rose-600">
                    {setupRegexError}
                  </p>
                )}
              </div>

              {setupGeneralError && (
                <div className="rounded-lg bg-rose-50 border border-rose-200/80 px-3.5 py-2.5 text-xs font-medium text-rose-700">
                  {setupGeneralError}
                </div>
              )}

              <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2.5">
                {isEditingSetup && (
                  <button
                    type="button"
                    onClick={() => setIsEditingSetup(false)}
                    className="h-9 px-3.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-xs font-medium text-slate-700 transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="submit"
                  disabled={savingSetup}
                  className="inline-flex items-center gap-2 h-9 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-xs sm:text-sm font-medium text-white shadow-xs transition-all cursor-pointer"
                >
                  {savingSetup && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  {savingSetup ? "Saving..." : "Save & Load Live Report"}
                </button>
              </div>
            </form>
          </section>
        </div>
      </div>
    );
  }

  const ga4 = report?.ga4 ?? null;
  const gsc = report?.gsc ?? null;
  const sheet = report?.sheet ?? null;
  const prevGa4 = report?.previous?.ga4 ?? null;
  const prevGsc = report?.previous?.gsc ?? null;
  const prevSheet = report?.previous?.sheet ?? null;

  const totalSegmentedClicks =
    (gsc?.brandedClicks ?? 0) + (gsc?.nonBrandedClicks ?? 0);
  const brandedSharePct =
    totalSegmentedClicks > 0
      ? Math.round(((gsc?.brandedClicks ?? 0) / totalSegmentedClicks) * 100)
      : 0;
  const nonBrandedSharePct =
    totalSegmentedClicks > 0 ? 100 - brandedSharePct : 0;

  const brandedCtr =
    gsc && gsc.brandedImpressions > 0
      ? (gsc.brandedClicks / gsc.brandedImpressions) * 100
      : 0;
  const nonBrandedCtr =
    gsc && gsc.nonBrandedImpressions > 0
      ? (gsc.nonBrandedClicks / gsc.nonBrandedImpressions) * 100
      : 0;

  const organicSharePct =
    ga4 && ga4.sessions > 0
      ? Math.min(100, Math.round((ga4.organicSessions / ga4.sessions) * 100))
      : 0;
  const otherSessions = ga4 ? Math.max(0, ga4.sessions - ga4.organicSessions) : 0;

  const prevRangeLabel = report?.previousRange?.label || "prior period";

  const keywordBarData = sheet
    ? [
        { bucket: "1st Pos", count: sheet.keywordsPos1 ?? 0 },
        { bucket: "Top 3", count: sheet.keywordsTop3 ?? 0 },
        { bucket: "Top 5", count: sheet.keywordsTop5 ?? 0 },
        { bucket: "Top 10", count: sheet.keywordsTop10 ?? 0 },
        { bucket: "Top 20", count: sheet.keywordsTop20 ?? 0 },
      ]
    : [];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 pb-16">
      {/* Sticky Top App Shell */}
      <header className="sticky top-0 z-30 h-14 bg-white/90 backdrop-blur-md border-b border-slate-200">
        <div className="max-w-6xl h-full mx-auto px-4 sm:px-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center shadow-xs shrink-0">
              <ShieldCheck className="w-4 h-4 text-white" />
            </div>
            <span className="text-base font-semibold tracking-tight text-slate-900">
              DataSure
            </span>
            <span className="hidden sm:inline text-slate-300">/</span>
            <span className="hidden sm:inline-flex px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200/70 text-xs font-medium">
              Client Portal
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void fetchLiveReport()}
              disabled={loadingReport || Boolean(customDateError)}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-xs font-medium text-white shadow-xs transition-all cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loadingReport ? "animate-spin" : ""}`}
              />
              Refresh
            </button>

            {clientConfig.source === "self" && (
              <button
                type="button"
                onClick={openEditSetup}
                aria-label="Edit Setup"
                title="Edit Setup"
                className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-xs font-medium text-slate-700 transition-colors cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Edit Setup</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-xs font-medium text-slate-700 transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-6 space-y-5">
        {/* 1. Executive Header Strip */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Live Performance Report
              </span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900">
              {clientConfig.name}
            </h1>
            <div className="flex flex-wrap items-center gap-2.5 mt-1.5">
              {resolvedRange.startDate &&
                resolvedRange.endDate &&
                !customDateError && (
                  <span className="text-xs font-mono tabular-nums text-slate-500">
                    {resolvedRange.startDate} &rarr; {resolvedRange.endDate}
                    {report?.previousRange?.label
                      ? ` • Comparing vs. ${report.previousRange.label}`
                      : ""}
                  </span>
                )}
              {showGscLagNote && (
                <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200/80 text-[11px] font-medium text-amber-700">
                  GSC data can lag 2&ndash;3 days
                </span>
              )}
              {customDateError && (
                <span className="text-xs font-medium text-rose-600">
                  {customDateError}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {datePreset === "custom" && (
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  value={customStartDate}
                  onChange={(e) => setCustomStartDate(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 font-mono tabular-nums text-xs font-medium text-slate-900 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15"
                />
                <span className="text-xs text-slate-400">&rarr;</span>
                <input
                  type="date"
                  value={customEndDate}
                  onChange={(e) => setCustomEndDate(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 font-mono tabular-nums text-xs font-medium text-slate-900 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15"
                />
              </div>
            )}

            <div className="inline-flex items-center p-1 rounded-lg bg-slate-100 border border-slate-200/70">
              {(
                [
                  { id: "weekly", label: "Weekly" },
                  { id: "monthly", label: "Monthly" },
                  { id: "quarterly", label: "Quarterly" },
                  { id: "custom", label: "Custom" },
                ] as const
              ).map((preset) => {
                const active = datePreset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => setDatePreset(preset.id)}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all cursor-pointer ${
                      active
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Missing / Expired Token Banner */}
        {!googleAccessToken && (
          <div className="rounded-xl bg-amber-50 border border-amber-200/80 p-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs sm:text-sm font-medium text-amber-800">
              Google OAuth session token expired. Sign in again to refresh live data.
            </p>
            <button
              type="button"
              onClick={() => void handleSignIn()}
              className="h-9 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 text-xs font-medium text-white cursor-pointer"
            >
              Re-authenticate with Google
            </button>
          </div>
        )}

        {reportError && (
          <div className="rounded-xl bg-rose-50 border border-rose-200/80 p-4 flex items-center gap-2.5 text-xs sm:text-sm font-medium text-rose-700">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{reportError}</span>
          </div>
        )}

        {/* 2. AI Performance Highlights Banner */}
        {(loadingSummary || highlights || summaryError) && (
          <section className="bg-indigo-50/50 border border-indigo-200/80 rounded-xl p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div className="flex flex-wrap items-center gap-2">
                <Sparkles className="w-4 h-4 text-indigo-600" />
                <h2 className="text-sm font-semibold tracking-tight text-slate-900">
                  AI Performance Highlights
                </h2>
                {resolvedRange.startDate &&
                  resolvedRange.endDate &&
                  report?.previousRange?.label && (
                    <span className="px-2 py-0.5 rounded-md bg-white border border-indigo-200/70 text-[11px] font-medium tabular-nums text-indigo-700">
                      {formatCurrentRangeLabel(
                        resolvedRange.startDate,
                        resolvedRange.endDate,
                        datePreset
                      )}{" "}
                      vs. {report.previousRange.label}
                    </span>
                  )}
              </div>

              {report && (
                <button
                  type="button"
                  onClick={() =>
                    void fetchAiSummary(
                      report,
                      formatCurrentRangeLabel(
                        resolvedRange.startDate,
                        resolvedRange.endDate,
                        datePreset
                      ),
                      clientConfig.name
                    )
                  }
                  disabled={loadingSummary}
                  aria-label="Regenerate highlights"
                  title="Regenerate highlights"
                  className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 disabled:opacity-50 text-xs font-medium text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${loadingSummary ? "animate-spin" : ""}`}
                  />
                  <span>Refresh</span>
                </button>
              )}
            </div>

            {loadingSummary ? (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 animate-pulse">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="rounded-lg bg-white/80 border border-indigo-100 p-4 space-y-2">
                    <div className="h-3.5 w-2/3 rounded bg-indigo-100" />
                    <div className="h-3 w-full rounded bg-indigo-50" />
                    <div className="h-3 w-5/6 rounded bg-indigo-50" />
                  </div>
                ))}
              </div>
            ) : highlights && highlights.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
                {highlights.map((bullet, idx) => (
                  <div
                    key={idx}
                    className="rounded-lg bg-white border border-indigo-100/90 p-4 text-xs sm:text-[13px] text-slate-700 leading-relaxed tabular-nums shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
                  >
                    {renderBoldSegments(bullet)}
                  </div>
                ))}
              </div>
            ) : summaryError ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-white/80 border border-slate-200/80 px-3.5 py-2.5">
                <span className="text-xs font-medium text-slate-500">
                  Highlights temporarily unavailable
                </span>
                {report && (
                  <button
                    type="button"
                    onClick={() =>
                      void fetchAiSummary(
                        report,
                        formatCurrentRangeLabel(
                          resolvedRange.startDate,
                          resolvedRange.endDate,
                          datePreset
                        ),
                        clientConfig.name
                      )
                    }
                    className="h-7 px-3 rounded-md bg-white border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Retry
                  </button>
                )}
              </div>
            ) : null}
          </section>
        )}

        {/* 3. North Star 4-Column Hero KPI Strip */}
        {loadingReport ? (
          <SectionSkeleton cards={4} />
        ) : (
          <section className="grid grid-cols-2 md:grid-cols-4 gap-3.5">
            {[
              {
                label: "Organic Users",
                source: "GA4",
                value: formatCount(ga4?.organicUsers),
                curr: ga4?.organicUsers,
                prev: prevGa4?.organicUsers,
                invert: false,
                icon: Users,
              },
              {
                label: "Total Search Clicks",
                source: "GSC",
                value: formatCount(gsc?.clicks),
                curr: gsc?.clicks,
                prev: prevGsc?.clicks,
                invert: false,
                icon: MousePointerClick,
              },
              {
                label: "Key Events",
                source: "GA4",
                value: formatCount(ga4?.keyEvents),
                curr: ga4?.keyEvents,
                prev: prevGa4?.keyEvents,
                invert: false,
                icon: Target,
              },
              {
                label: "Average Position",
                source: "GSC",
                value: formatPosition(gsc?.position),
                curr: gsc?.position,
                prev: prevGsc?.position,
                invert: true,
                icon: TrendingUp,
              },
            ].map((card) => {
              const Icon = card.icon;
              return (
                <div
                  key={card.label}
                  className="bg-white rounded-xl border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.04)] p-4 flex flex-col justify-between gap-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="w-7 h-7 rounded-lg bg-indigo-50 border border-indigo-100 flex items-center justify-center shrink-0">
                        <Icon className="w-3.5 h-3.5 text-indigo-600" />
                      </div>
                      <span className="text-xs font-medium text-slate-600 truncate">
                        {card.label}
                      </span>
                    </div>
                    <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[10px] font-semibold uppercase tracking-wide shrink-0">
                      {card.source}
                    </span>
                  </div>

                  <div className="flex items-baseline justify-between gap-2">
                    <p className="text-2xl font-semibold tabular-nums tracking-tight text-slate-900">
                      {card.value}
                    </p>
                    <DeltaBadge
                      current={card.curr}
                      previous={card.prev}
                      invertPolarity={card.invert}
                    />
                  </div>

                  <p className="text-[11px] text-slate-400 tabular-nums truncate">
                    vs. {prevRangeLabel}
                  </p>
                </div>
              );
            })}
          </section>
        )}

        {/* 4. Section 1: Traffic & Engagement (Google Analytics 4) */}
        <section className="bg-white text-slate-900 rounded-xl border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.04)] p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-5">
            <div className="flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-indigo-600" />
              <h2 className="text-base font-semibold tracking-tight text-slate-900">
                Traffic &amp; Engagement
              </h2>
            </div>
            <span className="px-2.5 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200/70 text-[11px] font-medium">
              Google Analytics 4
            </span>
          </div>

          {loadingReport ? (
            <SectionSkeleton cards={6} />
          ) : ga4 ? (
            <div className="space-y-5">
              {/* Top 12-col row: 8-col AreaChart + 4-col Organic Traffic Share */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-8 rounded-xl bg-slate-50/60 border border-slate-200/80 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <p className="text-xs font-semibold text-slate-800">
                      Organic Users vs. Total Sessions Trend
                    </p>
                    <div className="flex items-center gap-3 text-[11px] font-medium text-slate-500">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full bg-indigo-600" />
                        Organic Users
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full bg-slate-400" />
                        Total Sessions
                      </span>
                    </div>
                  </div>

                  {ga4.dailyTrend && ga4.dailyTrend.length > 0 ? (
                    <div className="h-56 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart
                          data={ga4.dailyTrend}
                          margin={{ top: 6, right: 8, left: -16, bottom: 0 }}
                        >
                          <defs>
                            <linearGradient id="ga4OrganicFill" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="5%" stopColor="#4f46e5" stopOpacity={0.22} />
                              <stop offset="95%" stopColor="#4f46e5" stopOpacity={0.01} />
                            </linearGradient>
                            <linearGradient id="ga4SessionsFill" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="5%" stopColor="#64748b" stopOpacity={0.14} />
                              <stop offset="95%" stopColor="#64748b" stopOpacity={0.01} />
                            </linearGradient>
                          </defs>
                          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                          <XAxis
                            dataKey="label"
                            tick={{ fontSize: 11, fill: "#64748b" }}
                            axisLine={false}
                            tickLine={false}
                            minTickGap={24}
                          />
                          <YAxis
                            tick={{ fontSize: 11, fill: "#64748b" }}
                            axisLine={false}
                            tickLine={false}
                            tickFormatter={formatCompactAxis}
                          />
                          <Tooltip
                            content={({ active, payload, label }) => {
                              if (!active || !payload?.length) return null;
                              return (
                                <div className="rounded-lg bg-white border border-slate-200 shadow-md px-3 py-2 text-xs">
                                  <p className="font-semibold text-slate-900 mb-1">{label}</p>
                                  {payload.map((entry) => (
                                    <div
                                      key={String(entry.dataKey)}
                                      className="flex items-center justify-between gap-4 tabular-nums text-slate-600"
                                    >
                                      <span>{entry.name}</span>
                                      <span className="font-semibold text-slate-900">
                                        {Number(entry.value ?? 0).toLocaleString()}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              );
                            }}
                          />
                          <Area
                            type="monotone"
                            dataKey="totalSessions"
                            name="Total Sessions"
                            stroke="#94a3b8"
                            strokeWidth={1.75}
                            fill="url(#ga4SessionsFill)"
                          />
                          <Area
                            type="monotone"
                            dataKey="organicUsers"
                            name="Organic Users"
                            stroke="#4f46e5"
                            strokeWidth={2}
                            fill="url(#ga4OrganicFill)"
                          />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  ) : (
                    <div className="h-56 flex items-center justify-center text-xs text-slate-400">
                      Daily trend data unavailable for this range.
                    </div>
                  )}
                </div>

                {/* 4-col Organic Traffic Share card */}
                <div className="lg:col-span-4 rounded-xl bg-slate-50/60 border border-slate-200/80 p-4 flex flex-col justify-between gap-4">
                  <div>
                    <p className="text-xs font-semibold text-slate-800">
                      Organic Traffic Share
                    </p>
                    <p className="mt-2 text-3xl font-semibold tabular-nums tracking-tight text-slate-900">
                      {organicSharePct}%
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      of total sessions driven by Organic Search
                    </p>
                  </div>

                  <div className="space-y-3">
                    <div className="w-full h-2.5 rounded-full bg-slate-200 overflow-hidden flex">
                      <div
                        className="h-full bg-indigo-600 transition-all duration-500"
                        style={{ width: `${organicSharePct}%` }}
                      />
                      <div
                        className="h-full bg-slate-400/70 transition-all duration-500"
                        style={{ width: `${100 - organicSharePct}%` }}
                      />
                    </div>

                    <div className="space-y-2 pt-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="inline-flex items-center gap-1.5 text-slate-600">
                          <span className="w-2 h-2 rounded-full bg-indigo-600" />
                          Organic Search
                        </span>
                        <span className="font-semibold tabular-nums text-slate-900">
                          {formatCount(ga4.organicSessions)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-xs">
                        <span className="inline-flex items-center gap-1.5 text-slate-600">
                          <span className="w-2 h-2 rounded-full bg-slate-400" />
                          Direct, Referral &amp; Other
                        </span>
                        <span className="font-semibold tabular-nums text-slate-900">
                          {formatCount(otherSessions)}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Bottom 6-column compact KPI row */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                {[
                  {
                    label: "Total Users",
                    value: formatCount(ga4.totalUsers),
                    curr: ga4.totalUsers,
                    prev: prevGa4?.totalUsers,
                  },
                  {
                    label: "New Users",
                    value: formatCount(ga4.newUsers),
                    curr: ga4.newUsers,
                    prev: prevGa4?.newUsers,
                  },
                  {
                    label: "Total Sessions",
                    value: formatCount(ga4.sessions),
                    curr: ga4.sessions,
                    prev: prevGa4?.sessions,
                  },
                  {
                    label: "Engaged Sessions",
                    value: formatCount(ga4.engagedSessions),
                    curr: ga4.engagedSessions,
                    prev: prevGa4?.engagedSessions,
                  },
                  {
                    label: "Engagement Rate",
                    value: formatPercent(ga4.engagementRatePercent),
                    curr: ga4.engagementRatePercent,
                    prev: prevGa4?.engagementRatePercent,
                  },
                  {
                    label: "Organic Sessions",
                    value: formatCount(ga4.organicSessions),
                    curr: ga4.organicSessions,
                    prev: prevGa4?.organicSessions,
                  },
                ].map((kpi) => (
                  <div
                    key={kpi.label}
                    className="rounded-xl bg-white border border-slate-200 p-3.5"
                  >
                    <p className="text-[11px] font-medium text-slate-500 truncate">
                      {kpi.label}
                    </p>
                    <div className="mt-1.5 flex items-baseline justify-between gap-1.5 flex-wrap">
                      <p className="text-lg font-semibold tabular-nums tracking-tight text-slate-900">
                        {kpi.value}
                      </p>
                      <DeltaBadge current={kpi.curr} previous={kpi.prev} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="rounded-lg bg-slate-50 border border-slate-200/70 p-4 text-xs sm:text-sm text-slate-500">
              {report?.errors.ga4 || "No GA4 data available for this date range."}
            </div>
          )}
        </section>

        {/* 5. Section 2: Search Performance & Top Queries (Google Search Console) */}
        <section className="bg-white text-slate-900 rounded-xl border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.04)] p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-5">
            <div className="flex items-center gap-2">
              <Search className="w-4 h-4 text-amber-600" />
              <h2 className="text-base font-semibold tracking-tight text-slate-900">
                Search Performance &amp; Top Queries
              </h2>
            </div>
            <span className="px-2.5 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200/70 text-[11px] font-medium">
              Google Search Console
            </span>
          </div>

          {loadingReport ? (
            <SectionSkeleton cards={4} />
          ) : gsc ? (
            <div className="space-y-5">
              {/* Top 12-col row: 8-col ComposedChart + 4-col Branded vs Non-Branded */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-8 rounded-xl bg-slate-50/60 border border-slate-200/80 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <p className="text-xs font-semibold text-slate-800">
                      Clicks &amp; Impressions Trend
                    </p>
                    <div className="flex items-center gap-3 text-[11px] font-medium text-slate-500">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full bg-indigo-600" />
                        Clicks
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full bg-amber-500" />
                        Impressions
                      </span>
                    </div>
                  </div>

                  {gsc.dailyTrend && gsc.dailyTrend.length > 0 ? (
                    <div className="h-56 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <ComposedChart
                          data={gsc.dailyTrend}
                          margin={{ top: 6, right: 4, left: -16, bottom: 0 }}
                        >
                          <defs>
                            <linearGradient id="gscImprFill" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.22} />
                              <stop offset="95%" stopColor="#f59e0b" stopOpacity={0.02} />
                            </linearGradient>
                          </defs>
                          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                          <XAxis
                            dataKey="label"
                            tick={{ fontSize: 11, fill: "#64748b" }}
                            axisLine={false}
                            tickLine={false}
                            minTickGap={24}
                          />
                          <YAxis
                            yAxisId="left"
                            tick={{ fontSize: 11, fill: "#64748b" }}
                            axisLine={false}
                            tickLine={false}
                            tickFormatter={formatCompactAxis}
                          />
                          <YAxis
                            yAxisId="right"
                            orientation="right"
                            tick={{ fontSize: 11, fill: "#d97706" }}
                            axisLine={false}
                            tickLine={false}
                            tickFormatter={formatCompactAxis}
                          />
                          <Tooltip
                            content={({ active, payload, label }) => {
                              if (!active || !payload?.length) return null;
                              return (
                                <div className="rounded-lg bg-white border border-slate-200 shadow-md px-3 py-2 text-xs">
                                  <p className="font-semibold text-slate-900 mb-1">{label}</p>
                                  {payload.map((entry) => (
                                    <div
                                      key={String(entry.dataKey)}
                                      className="flex items-center justify-between gap-4 tabular-nums text-slate-600"
                                    >
                                      <span>{entry.name}</span>
                                      <span className="font-semibold text-slate-900">
                                        {Number(entry.value ?? 0).toLocaleString()}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              );
                            }}
                          />
                          <Area
                            yAxisId="right"
                            type="monotone"
                            dataKey="impressions"
                            name="Impressions"
                            stroke="#f59e0b"
                            strokeWidth={1.5}
                            fill="url(#gscImprFill)"
                          />
                          <Line
                            yAxisId="left"
                            type="monotone"
                            dataKey="clicks"
                            name="Clicks"
                            stroke="#4f46e5"
                            strokeWidth={2}
                            dot={false}
                          />
                        </ComposedChart>
                      </ResponsiveContainer>
                    </div>
                  ) : (
                    <div className="h-56 flex items-center justify-center text-xs text-slate-400">
                      Daily search trend unavailable for this range.
                    </div>
                  )}
                </div>

                {/* 4-col Branded vs Non-Branded */}
                <div className="lg:col-span-4 rounded-xl bg-slate-50/60 border border-slate-200/80 p-4 flex flex-col justify-between gap-3">
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-2.5">
                      <p className="text-xs font-semibold text-slate-800">
                        Branded vs. Non-Branded
                      </p>
                      {totalSegmentedClicks > 0 && (
                        <span className="text-[11px] font-medium tabular-nums text-slate-500">
                          {nonBrandedSharePct}% Non-Branded
                        </span>
                      )}
                    </div>

                    {totalSegmentedClicks > 0 && (
                      <div className="w-full h-2.5 rounded-full bg-slate-200 overflow-hidden flex">
                        <div
                          className="h-full bg-emerald-500"
                          style={{ width: `${nonBrandedSharePct}%` }}
                        />
                        <div
                          className="h-full bg-indigo-600"
                          style={{ width: `${brandedSharePct}%` }}
                        />
                      </div>
                    )}
                  </div>

                  <div className="space-y-2.5">
                    <div className="rounded-lg bg-white border border-slate-200 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full bg-emerald-500" />
                          <span className="text-xs font-semibold text-slate-900">Non-Branded</span>
                        </div>
                        <DeltaBadge
                          current={gsc.nonBrandedClicks}
                          previous={prevGsc?.nonBrandedClicks}
                        />
                      </div>
                      <div className="mt-2 grid grid-cols-3 gap-2 text-[11px] tabular-nums">
                        <div>
                          <p className="text-slate-400">Clicks</p>
                          <p className="font-semibold text-slate-900">{formatCount(gsc.nonBrandedClicks)}</p>
                        </div>
                        <div>
                          <p className="text-slate-400">Impr.</p>
                          <p className="font-semibold text-slate-900">{formatCompactAxis(gsc.nonBrandedImpressions)}</p>
                        </div>
                        <div>
                          <p className="text-slate-400">CTR</p>
                          <p className="font-semibold text-slate-900">{formatPercent(nonBrandedCtr)}</p>
                        </div>
                      </div>
                    </div>

                    <div className="rounded-lg bg-white border border-slate-200 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full bg-indigo-600" />
                          <span className="text-xs font-semibold text-slate-900">Branded</span>
                        </div>
                        <DeltaBadge
                          current={gsc.brandedClicks}
                          previous={prevGsc?.brandedClicks}
                        />
                      </div>
                      <div className="mt-2 grid grid-cols-3 gap-2 text-[11px] tabular-nums">
                        <div>
                          <p className="text-slate-400">Clicks</p>
                          <p className="font-semibold text-slate-900">{formatCount(gsc.brandedClicks)}</p>
                        </div>
                        <div>
                          <p className="text-slate-400">Impr.</p>
                          <p className="font-semibold text-slate-900">{formatCompactAxis(gsc.brandedImpressions)}</p>
                        </div>
                        <div>
                          <p className="text-slate-400">CTR</p>
                          <p className="font-semibold text-slate-900">{formatPercent(brandedCtr)}</p>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Bottom Table: Top 5 Search Queries */}
              <div className="rounded-xl border border-slate-200/80 overflow-hidden">
                <div className="px-4 py-3 bg-slate-50/70 border-b border-slate-200/80 flex items-center justify-between">
                  <p className="text-xs font-semibold text-slate-800">
                    Top 5 Search Queries
                  </p>
                  <span className="text-[11px] text-slate-500 tabular-nums">
                    Impressions: {formatCount(gsc.impressions)} &bull; CTR: {formatPercent(gsc.ctrPercent)}
                  </span>
                </div>

                {gsc.topQueries && gsc.topQueries.length > 0 ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200/80 text-[11px] font-medium uppercase tracking-wider text-slate-500 bg-white">
                          <th className="py-2.5 px-4">Search Query</th>
                          <th className="py-2.5 px-3">Segment</th>
                          <th className="py-2.5 px-3 text-right">Clicks</th>
                          <th className="py-2.5 px-3 text-right">Impressions</th>
                          <th className="py-2.5 px-3 text-right">CTR</th>
                          <th className="py-2.5 px-4 text-right">Avg. Pos</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {gsc.topQueries.map((row) => (
                          <tr key={row.query} className="hover:bg-slate-50/60">
                            <td className="py-2.5 px-4 font-medium text-slate-900 max-w-[260px] truncate">
                              {row.query}
                            </td>
                            <td className="py-2.5 px-3">
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium ${
                                  row.segment === "Branded"
                                    ? "bg-indigo-50 text-indigo-700 border border-indigo-200/80"
                                    : "bg-emerald-50 text-emerald-700 border border-emerald-200/80"
                                }`}
                              >
                                {row.segment}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right font-semibold tabular-nums text-slate-900">
                              {formatCount(row.clicks)}
                            </td>
                            <td className="py-2.5 px-3 text-right tabular-nums text-slate-600">
                              {formatCount(row.impressions)}
                            </td>
                            <td className="py-2.5 px-3 text-right tabular-nums text-slate-600">
                              {formatPercent(row.ctr)}
                            </td>
                            <td className="py-2.5 px-4 text-right font-medium tabular-nums text-slate-900">
                              {formatPosition(row.position)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="p-4 text-xs text-slate-400">
                    No query data available for this range.
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="rounded-lg bg-slate-50 border border-slate-200/70 p-4 text-xs sm:text-sm text-slate-500">
              {report?.errors.gsc ||
                "No Search Console data available for this date range."}
            </div>
          )}
        </section>

        {/* 6. Section 3: Rankings, Authority & Technical Speed (Master Sheet) */}
        <section className="bg-white text-slate-900 rounded-xl border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.04)] p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-5">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-emerald-600" />
              <h2 className="text-base font-semibold tracking-tight text-slate-900">
                Rankings, Authority &amp; Technical Speed
              </h2>
            </div>
            <span className="px-2.5 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200/70 text-[11px] font-medium tabular-nums">
              Master Sheet{sheet ? ` • ${sheet.column}` : ""}
            </span>
          </div>

          {loadingReport ? (
            <SectionSkeleton cards={3} />
          ) : sheet ? (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
              {/* Column 1: Keyword Rankings BarChart */}
              <div className="rounded-xl bg-slate-50/70 border border-slate-200/80 p-4 flex flex-col justify-between gap-3">
                <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
                  Keyword Rankings
                </p>

                <div className="h-44 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={keywordBarData}
                      layout="vertical"
                      margin={{ top: 2, right: 16, left: 4, bottom: 2 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
                      <XAxis type="number" hide />
                      <YAxis
                        type="category"
                        dataKey="bucket"
                        width={54}
                        tick={{ fontSize: 11, fill: "#475569" }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        content={({ active, payload }) => {
                          if (!active || !payload?.length) return null;
                          const item = payload[0];
                          return (
                            <div className="rounded-lg bg-white border border-slate-200 shadow-md px-2.5 py-1.5 text-xs tabular-nums">
                              <span className="font-semibold text-slate-900">
                                {item.payload.bucket}: {Number(item.value ?? 0).toLocaleString()}
                              </span>
                            </div>
                          );
                        }}
                      />
                      <Bar dataKey="count" fill="#4f46e5" radius={[0, 4, 4, 0]} barSize={16} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>

                <div className="grid grid-cols-5 gap-1.5 pt-2 border-t border-slate-200/80 text-center">
                  {[
                    { label: "1st", val: sheet.keywordsPos1 },
                    { label: "Top 3", val: sheet.keywordsTop3 },
                    { label: "Top 5", val: sheet.keywordsTop5 },
                    { label: "Top 10", val: sheet.keywordsTop10 },
                    { label: "Top 20", val: sheet.keywordsTop20 },
                  ].map((b) => (
                    <div key={b.label} className="rounded-md bg-white border border-slate-200/80 py-1.5 px-1">
                      <p className="text-[10px] font-medium text-slate-400">{b.label}</p>
                      <p className="text-xs font-semibold tabular-nums text-slate-900">
                        {formatCount(b.val)}
                      </p>
                    </div>
                  ))}
                </div>
              </div>

              {/* Column 2: Domain Authority & Links */}
              <div className="rounded-xl bg-slate-50/70 border border-slate-200/80 p-4 space-y-2.5">
                <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
                  Domain Authority &amp; Links
                </p>
                <div className="rounded-lg bg-white border border-slate-200/80 divide-y divide-slate-100">
                  {[
                    {
                      label: "Referring Domains",
                      value: formatCount(sheet.referringDomains),
                      curr: sheet.referringDomains,
                      prev: prevSheet?.referringDomains,
                    },
                    {
                      label: "Backlinks Created",
                      value: formatCount(sheet.backlinksCreated),
                      curr: sheet.backlinksCreated,
                      prev: prevSheet?.backlinksCreated,
                    },
                    {
                      label: "Authority Outreach",
                      value: formatCount(sheet.authorityOutreach),
                      curr: sheet.authorityOutreach,
                      prev: prevSheet?.authorityOutreach,
                    },
                    {
                      label: "Domain Rating (DR)",
                      value: formatCount(sheet.domainRating),
                      curr: sheet.domainRating,
                      prev: prevSheet?.domainRating,
                    },
                    {
                      label: "Domain Authority (DA)",
                      value: formatCount(sheet.domainAuthority),
                      curr: sheet.domainAuthority,
                      prev: prevSheet?.domainAuthority,
                    },
                  ].map((row) => (
                    <div
                      key={row.label}
                      className="flex items-center justify-between px-3.5 py-2.5 gap-2"
                    >
                      <span className="text-xs font-medium text-slate-600">
                        {row.label}
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        {row.prev !== null && row.prev !== undefined && (
                          <span className="text-[11px] text-slate-400 tabular-nums">
                            prev {formatCount(row.prev)}
                          </span>
                        )}
                        <DeltaBadge current={row.curr} previous={row.prev} />
                        <span className="text-sm font-semibold tabular-nums text-slate-900 min-w-[2.5rem] text-right">
                          {row.value}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Column 3: Technical Page Speed */}
              <div className="rounded-xl bg-slate-50/70 border border-slate-200/80 p-4 space-y-3">
                <div className="flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5 text-slate-500" />
                  <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
                    Technical Page Speed
                  </p>
                </div>
                <div className="space-y-3">
                  <SpeedGauge
                    label="Desktop Speed"
                    score={sheet.desktopPageSpeed}
                    prevScore={prevSheet?.desktopPageSpeed}
                  />
                  <SpeedGauge
                    label="Mobile Speed"
                    score={sheet.mobilePageSpeed}
                    prevScore={prevSheet?.mobilePageSpeed}
                  />
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-xl bg-slate-50 border border-slate-200/70 p-6 text-center space-y-1">
              <p className="text-xs sm:text-sm font-medium text-slate-700">
                No SEO snapshot logged for this date range
              </p>
              <p className="text-xs text-slate-500">
                {report?.errors.sheet ||
                  "Keyword rankings, authority, and page speed snapshots are logged on Monthly and Quarterly periods."}
              </p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
