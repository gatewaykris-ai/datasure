import { NextResponse } from "next/server";
import {
  SHEET_METRIC_ALIASES,
  normalizeGa4PropertyId,
  queryGscAggregate,
  queryMasterSheetTab,
  resolveExpectedPeriodCandidates,
  roundTo,
} from "@/lib/audit-engine";
import { buildGscBrandRegex, validateBrandRegex } from "@/lib/brand-regex";
import { parseShorthandNumber } from "@/lib/deck-extractor";

export interface Ga4DailyPoint {
  date: string;
  label: string;
  organicUsers: number;
  totalSessions: number;
}

export interface ClientReportGa4Data {
  totalUsers: number;
  newUsers: number;
  sessions: number;
  engagedSessions: number;
  engagementRatePercent: number;
  organicUsers: number;
  organicSessions: number;
  keyEvents: number;
  dailyTrend?: Ga4DailyPoint[];
}

export interface GscDailyPoint {
  date: string;
  label: string;
  clicks: number;
  impressions: number;
}

export interface GscTopQuery {
  query: string;
  segment: "Branded" | "Non-Branded";
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface ClientReportGscData {
  clicks: number;
  impressions: number;
  ctrPercent: number;
  position: number;
  brandedClicks: number;
  brandedImpressions: number;
  nonBrandedClicks: number;
  nonBrandedImpressions: number;
  dailyTrend?: GscDailyPoint[];
  topQueries?: GscTopQuery[];
}

export interface ClientReportSheetData {
  tabName: string;
  column: string;
  keywordsPos1: number | null;
  keywordsTop3: number | null;
  keywordsTop5: number | null;
  keywordsTop10: number | null;
  keywordsTop20: number | null;
  referringDomains: number | null;
  backlinksCreated: number | null;
  authorityOutreach: number | null;
  domainRating: number | null;
  domainAuthority: number | null;
  desktopPageSpeed: number | null;
  mobilePageSpeed: number | null;
}

export interface ClientReportResponse {
  ga4: ClientReportGa4Data | null;
  gsc: ClientReportGscData | null;
  sheet: ClientReportSheetData | null;
  previous: {
    ga4: ClientReportGa4Data | null;
    gsc: ClientReportGscData | null;
    sheet: ClientReportSheetData | null;
  };
  previousRange: {
    startDate: string;
    endDate: string;
    label: string;
  };
  errors: {
    ga4: string | null;
    gsc: string | null;
    sheet: string | null;
  };
}

function toUtcIsoDate(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function resolvePreviousPeriodRange(
  startDate: string,
  endDate: string,
  rangePreset?: string
): { startDate: string; endDate: string; label: string } {
  const [sy, sm, sd] = startDate.split("-").map(Number);
  const [ey, em, ed] = endDate.split("-").map(Number);

  if (rangePreset === "monthly") {
    const prevEnd = new Date(Date.UTC(sy, sm - 1, 0));
    const prevStart = new Date(
      Date.UTC(prevEnd.getUTCFullYear(), prevEnd.getUTCMonth(), 1)
    );
    const label = prevStart.toLocaleString("en-US", {
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    });
    return {
      startDate: toUtcIsoDate(prevStart),
      endDate: toUtcIsoDate(prevEnd),
      label,
    };
  }

  if (rangePreset === "quarterly") {
    const currentQuarter = Math.floor((sm - 1) / 3);
    const prevYear = currentQuarter === 0 ? sy - 1 : sy;
    const prevStartMonth = currentQuarter === 0 ? 9 : (currentQuarter - 1) * 3;
    const prevStart = new Date(Date.UTC(prevYear, prevStartMonth, 1));
    const prevEnd = new Date(Date.UTC(prevYear, prevStartMonth + 3, 0));
    const qNum = prevStartMonth / 3 + 1;
    return {
      startDate: toUtcIsoDate(prevStart),
      endDate: toUtcIsoDate(prevEnd),
      label: `Q${qNum} ${prevYear}`,
    };
  }

  const startMs = Date.UTC(sy, sm - 1, sd);
  const endMs = Date.UTC(ey, em - 1, ed);
  const days = Math.max(1, Math.round((endMs - startMs) / 86_400_000) + 1);
  const prevEnd = new Date(startMs - 86_400_000);
  const prevStart = new Date(startMs - days * 86_400_000);
  return {
    startDate: toUtcIsoDate(prevStart),
    endDate: toUtcIsoDate(prevEnd),
    label: `prev ${days} day${days === 1 ? "" : "s"}`,
  };
}

function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function formatShortDateLabel(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate;
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const month = dt.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  return `${month} ${d}`;
}

function normalizeGa4Date(rawDate: string): string {
  if (/^\d{8}$/.test(rawDate)) {
    return `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`;
  }
  return rawDate;
}

async function runGa4DailyMetric(
  propertyId: string,
  startDate: string,
  endDate: string,
  metricName: string,
  accessToken: string,
  organicOnly: boolean
): Promise<Map<string, number>> {
  const endpoint = `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`;
  const requestBody: Record<string, unknown> = {
    dateRanges: [{ startDate, endDate }],
    dimensions: [{ name: "date" }],
    metrics: [{ name: metricName }],
    orderBys: [{ dimension: { dimensionName: "date" } }],
    limit: 400,
  };
  if (organicOnly) {
    requestBody.dimensionFilter = {
      filter: {
        fieldName: "sessionDefaultChannelGroup",
        stringFilter: {
          matchType: "EXACT",
          value: "Organic Search",
        },
      },
    };
  }

  const map = new Map<string, number>();
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return map;

    const data = (await response.json()) as {
      rows?: Array<{
        dimensionValues?: Array<{ value?: string }>;
        metricValues?: Array<{ value?: string }>;
      }>;
    };
    for (const row of data.rows ?? []) {
      const rawDate = row.dimensionValues?.[0]?.value ?? "";
      if (!rawDate) continue;
      const iso = normalizeGa4Date(rawDate);
      const val = Number(row.metricValues?.[0]?.value ?? "0");
      map.set(iso, Number.isFinite(val) ? Math.round(val) : 0);
    }
  } catch {
    // Graceful fallback to empty map
  }
  return map;
}

async function fetchGa4DailyTrend(
  rawPropertyId: string,
  startDate: string,
  endDate: string,
  accessToken: string
): Promise<Ga4DailyPoint[]> {
  const propertyId = normalizeGa4PropertyId(rawPropertyId);
  if (!propertyId) return [];

  const [sessionsMap, organicUsersMap] = await Promise.all([
    runGa4DailyMetric(propertyId, startDate, endDate, "sessions", accessToken, false),
    runGa4DailyMetric(propertyId, startDate, endDate, "totalUsers", accessToken, true),
  ]);

  const allDates = Array.from(
    new Set([...sessionsMap.keys(), ...organicUsersMap.keys()])
  ).sort();

  return allDates.map((date) => ({
    date,
    label: formatShortDateLabel(date),
    organicUsers: organicUsersMap.get(date) ?? 0,
    totalSessions: sessionsMap.get(date) ?? 0,
  }));
}

async function fetchGscDailyTrend(
  rawSiteUrl: string,
  startDate: string,
  endDate: string,
  accessToken: string
): Promise<GscDailyPoint[]> {
  const siteUrl = rawSiteUrl.trim();
  if (!siteUrl) return [];

  const endpoint = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(
    siteUrl
  )}/searchAnalytics/query`;

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        startDate,
        endDate,
        dimensions: ["date"],
        dataState: "all",
        rowLimit: 500,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return [];

    const data = (await response.json()) as {
      rows?: Array<{
        keys?: string[];
        clicks?: number;
        impressions?: number;
      }>;
    };

    return (data.rows ?? [])
      .filter((row) => row.keys?.[0])
      .map((row) => {
        const date = row.keys![0];
        return {
          date,
          label: formatShortDateLabel(date),
          clicks: Math.round(row.clicks ?? 0),
          impressions: Math.round(row.impressions ?? 0),
        };
      })
      .sort((a, b) => a.date.localeCompare(b.date));
  } catch {
    return [];
  }
}

async function fetchGscTopQueries(
  rawSiteUrl: string,
  brandRegex: string,
  clientName: string,
  startDate: string,
  endDate: string,
  accessToken: string
): Promise<GscTopQuery[]> {
  const siteUrl = rawSiteUrl.trim();
  if (!siteUrl) return [];

  const fallbackName =
    clientName.trim() ||
    siteUrl.replace(/^sc-domain:/i, "").replace(/^https?:\/\//i, "").replace(/\/$/, "");
  const brandRegexSpec = buildGscBrandRegex(brandRegex, fallbackName);
  let classifier: RegExp | null = null;
  if (brandRegexSpec?.expression) {
    try {
      const jsPattern = brandRegexSpec.expression.replace(/^(?:\(\?[imsU-]+\))+/, "");
      if (jsPattern) {
        classifier = new RegExp(jsPattern, "i");
      }
    } catch {
      classifier = null;
    }
  }

  const endpoint = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(
    siteUrl
  )}/searchAnalytics/query`;

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        startDate,
        endDate,
        dimensions: ["query"],
        dataState: "all",
        rowLimit: 5,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return [];

    const data = (await response.json()) as {
      rows?: Array<{
        keys?: string[];
        clicks?: number;
        impressions?: number;
        ctr?: number;
        position?: number;
      }>;
    };

    return (data.rows ?? [])
      .filter((row) => row.keys?.[0])
      .slice(0, 5)
      .map((row) => {
        const query = row.keys![0];
        const isBranded = classifier ? classifier.test(query) : false;
        return {
          query,
          segment: isBranded ? "Branded" : "Non-Branded",
          clicks: Math.round(row.clicks ?? 0),
          impressions: Math.round(row.impressions ?? 0),
          ctr: roundTo((row.ctr ?? 0) * 100, 2),
          position: roundTo(row.position ?? 0, 1),
        };
      });
  } catch {
    return [];
  }
}

async function runGa4ReportRequest(
  propertyId: string,
  startDate: string,
  endDate: string,
  metrics: string[],
  accessToken: string,
  organicOnly: boolean
): Promise<{
  ok: boolean;
  values: Record<string, number>;
  errorMessage?: string;
}> {
  const endpoint = `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`;
  const requestBody: Record<string, unknown> = {
    dateRanges: [{ startDate, endDate }],
    metrics: metrics.map((name) => ({ name })),
  };
  if (organicOnly) {
    requestBody.dimensionFilter = {
      filter: {
        fieldName: "sessionDefaultChannelGroup",
        stringFilter: {
          matchType: "EXACT",
          value: "Organic Search",
        },
      },
    };
  }

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      const errorText = await response.text();
      let detail = errorText;
      try {
        const parsed = JSON.parse(errorText) as { error?: { message?: string } };
        detail = parsed.error?.message ?? errorText;
      } catch {
        // Keep raw error text
      }
      return {
        ok: false,
        values: {},
        errorMessage: `GA4 API HTTP ${response.status}: ${detail}`,
      };
    }

    const data = (await response.json()) as {
      rows?: Array<{ metricValues?: Array<{ value?: string }> }>;
    };
    const metricValues = data.rows?.[0]?.metricValues ?? [];
    const values: Record<string, number> = {};
    metrics.forEach((name, idx) => {
      const num = Number(metricValues[idx]?.value ?? "0");
      values[name] = Number.isFinite(num) ? num : 0;
    });
    return { ok: true, values };
  } catch (error) {
    return {
      ok: false,
      values: {},
      errorMessage:
        error instanceof Error
          ? `GA4 network error: ${error.message}`
          : "Unknown GA4 network error.",
    };
  }
}

async function fetchGa4ClientReport(
  rawPropertyId: string,
  startDate: string,
  endDate: string,
  accessToken: string
): Promise<{ data: ClientReportGa4Data | null; error: string | null }> {
  const propertyId = normalizeGa4PropertyId(rawPropertyId);
  if (!propertyId) {
    return { data: null, error: "GA4 Property ID is not configured." };
  }

  const [allRes, organicRes] = await Promise.all([
    runGa4ReportRequest(
      propertyId,
      startDate,
      endDate,
      [
        "totalUsers",
        "newUsers",
        "sessions",
        "engagedSessions",
        "engagementRate",
        "keyEvents",
      ],
      accessToken,
      false
    ),
    runGa4ReportRequest(
      propertyId,
      startDate,
      endDate,
      ["totalUsers", "sessions"],
      accessToken,
      true
    ),
  ]);

  if (!allRes.ok) {
    return { data: null, error: allRes.errorMessage ?? "GA4 lookup failed." };
  }

  const engagementRateRaw = allRes.values.engagementRate ?? 0;
  return {
    data: {
      totalUsers: Math.round(allRes.values.totalUsers ?? 0),
      newUsers: Math.round(allRes.values.newUsers ?? 0),
      sessions: Math.round(allRes.values.sessions ?? 0),
      engagedSessions: Math.round(allRes.values.engagedSessions ?? 0),
      engagementRatePercent: roundTo(engagementRateRaw * 100, 2),
      organicUsers: organicRes.ok ? Math.round(organicRes.values.totalUsers ?? 0) : 0,
      organicSessions: organicRes.ok ? Math.round(organicRes.values.sessions ?? 0) : 0,
      keyEvents: Math.round(allRes.values.keyEvents ?? 0),
    },
    error: organicRes.ok ? null : organicRes.errorMessage ?? null,
  };
}

async function fetchGscClientReport(
  rawSiteUrl: string,
  brandRegex: string,
  clientName: string,
  startDate: string,
  endDate: string,
  accessToken: string
): Promise<{ data: ClientReportGscData | null; error: string | null }> {
  const siteUrl = rawSiteUrl.trim();
  if (!siteUrl) {
    return { data: null, error: "Search Console Site URL is not configured." };
  }

  const fallbackName =
    clientName.trim() ||
    siteUrl.replace(/^sc-domain:/i, "").replace(/^https?:\/\//i, "").replace(/\/$/, "");
  const brandRegexSpec = buildGscBrandRegex(brandRegex, fallbackName);

  const [overall, branded, nonBranded] = await Promise.all([
    queryGscAggregate(siteUrl, startDate, endDate, null, null, accessToken),
    queryGscAggregate(
      siteUrl,
      startDate,
      endDate,
      "BRANDED",
      brandRegexSpec,
      accessToken
    ),
    queryGscAggregate(
      siteUrl,
      startDate,
      endDate,
      "NON_BRANDED",
      brandRegexSpec,
      accessToken
    ),
  ]);

  if (!overall.ok) {
    return { data: null, error: overall.errorMessage ?? "GSC lookup failed." };
  }

  return {
    data: {
      clicks: overall.clicks,
      impressions: overall.impressions,
      ctrPercent: roundTo(overall.ctrPercent, 2),
      position: overall.position,
      brandedClicks: branded.ok ? branded.clicks : 0,
      brandedImpressions: branded.ok ? branded.impressions : 0,
      nonBrandedClicks: nonBranded.ok ? nonBranded.clicks : 0,
      nonBrandedImpressions: nonBranded.ok ? nonBranded.impressions : 0,
    },
    error: null,
  };
}

function readSheetMetricValue(
  rows: string[][],
  colIdx: number,
  metricType: keyof typeof SHEET_METRIC_ALIASES
): number | null {
  const aliases = SHEET_METRIC_ALIASES[metricType] ?? [];
  for (let r = 1; r < rows.length; r++) {
    const label = String(rows[r]?.[0] ?? "").trim().toLowerCase();
    if (aliases.includes(label)) {
      const rawCell = String(rows[r]?.[colIdx] ?? "").trim();
      return rawCell ? parseShorthandNumber(rawCell) : null;
    }
  }
  return null;
}

function extractSheetColumnData(
  rows: string[][],
  tabName: string,
  startDate: string,
  endDate: string
): { data: ClientReportSheetData | null; missingLabel: string } {
  const headerRow = rows[0] ?? [];
  const { candidates, displayLabel } = resolveExpectedPeriodCandidates(
    startDate,
    endDate
  );

  let matchedColIdx = -1;
  let matchedHeader = "";
  for (const candidate of candidates) {
    const normalizedCandidate = candidate.trim().toLowerCase();
    const idx = headerRow.findIndex(
      (cell) => String(cell ?? "").trim().toLowerCase() === normalizedCandidate
    );
    if (idx >= 1) {
      matchedColIdx = idx;
      matchedHeader = String(headerRow[idx] ?? "").trim();
      break;
    }
  }

  if (matchedColIdx === -1) {
    return { data: null, missingLabel: displayLabel };
  }

  return {
    missingLabel: displayLabel,
    data: {
      tabName,
      column: matchedHeader,
      keywordsPos1: readSheetMetricValue(rows, matchedColIdx, "sheet_keywords_pos_1"),
      keywordsTop3: readSheetMetricValue(rows, matchedColIdx, "sheet_keywords_top_3"),
      keywordsTop5: readSheetMetricValue(rows, matchedColIdx, "sheet_keywords_top_5"),
      keywordsTop10: readSheetMetricValue(rows, matchedColIdx, "sheet_keywords_top_10"),
      keywordsTop20: readSheetMetricValue(rows, matchedColIdx, "sheet_keywords_top_20"),
      referringDomains: readSheetMetricValue(
        rows,
        matchedColIdx,
        "sheet_referring_domains"
      ),
      backlinksCreated: readSheetMetricValue(
        rows,
        matchedColIdx,
        "sheet_backlinks_created"
      ),
      authorityOutreach: readSheetMetricValue(
        rows,
        matchedColIdx,
        "sheet_authority_outreach"
      ),
      domainRating: readSheetMetricValue(rows, matchedColIdx, "sheet_domain_rating"),
      domainAuthority: readSheetMetricValue(
        rows,
        matchedColIdx,
        "sheet_domain_authority"
      ),
      desktopPageSpeed: readSheetMetricValue(
        rows,
        matchedColIdx,
        "sheet_desktop_page_speed"
      ),
      mobilePageSpeed: readSheetMetricValue(
        rows,
        matchedColIdx,
        "sheet_mobile_page_speed"
      ),
    },
  };
}

async function fetchSheetClientReportDual(
  sheetTabName: string,
  startDate: string,
  endDate: string,
  prevStartDate: string,
  prevEndDate: string,
  accessToken: string
): Promise<{
  current: ClientReportSheetData | null;
  previous: ClientReportSheetData | null;
  error: string | null;
}> {
  const masterSheetId = process.env.MASTER_METRICS_SHEET_ID?.trim() ?? "";
  if (!masterSheetId) {
    return {
      current: null,
      previous: null,
      error: "MASTER_METRICS_SHEET_ID is not configured on the server.",
    };
  }
  const tabName = sheetTabName.trim();
  if (!tabName) {
    return {
      current: null,
      previous: null,
      error: "No Master Sheet tab configured for this client.",
    };
  }

  const sheetRes = await queryMasterSheetTab(masterSheetId, tabName, accessToken);
  if (!sheetRes.ok) {
    return {
      current: null,
      previous: null,
      error: sheetRes.errorMessage ?? `Failed to read Sheet tab '${tabName}'.`,
    };
  }

  if (sheetRes.rows.length === 0) {
    return {
      current: null,
      previous: null,
      error: `No monthly SEO metrics logged in Sheet tab '${tabName}' yet.`,
    };
  }

  const currentCol = extractSheetColumnData(sheetRes.rows, tabName, startDate, endDate);
  const prevCol = extractSheetColumnData(
    sheetRes.rows,
    tabName,
    prevStartDate,
    prevEndDate
  );

  return {
    current: currentCol.data,
    previous: prevCol.data,
    error: currentCol.data
      ? null
      : `No monthly SEO metrics logged for '${currentCol.missingLabel}' in tab '${tabName}' yet.`,
  };
}

export async function POST(request: Request) {
  try {
    const authHeader = request.headers.get("authorization") ?? "";
    const accessToken = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (!accessToken) {
      return NextResponse.json(
        { error: "Sign in with Google first to load your live performance report." },
        { status: 401 }
      );
    }

    let body: {
      ga4PropertyId?: string;
      gscSiteUrl?: string;
      brandRegex?: string;
      sheetTabName?: string;
      clientName?: string;
      startDate?: string;
      endDate?: string;
      rangePreset?: string;
    };

    try {
      body = (await request.json()) as typeof body;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body." },
        { status: 400 }
      );
    }

    const ga4PropertyId = String(body.ga4PropertyId ?? "").trim();
    const gscSiteUrl = String(body.gscSiteUrl ?? "").trim();
    const brandRegex = String(body.brandRegex ?? "").trim();
    const clientName = String(body.clientName ?? "").trim();
    const sheetTabName = String(body.sheetTabName ?? "").trim() || clientName;
    const startDate = String(body.startDate ?? "").trim();
    const endDate = String(body.endDate ?? "").trim();
    const rangePreset = String(body.rangePreset ?? "").trim().toLowerCase();

    if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate)) {
      return NextResponse.json(
        { error: "Please provide valid YYYY-MM-DD startDate and endDate values." },
        { status: 400 }
      );
    }

    if (startDate > endDate) {
      return NextResponse.json(
        { error: "Start Date must be on or before End Date." },
        { status: 400 }
      );
    }

    if (brandRegex) {
      const regexCheck = validateBrandRegex(brandRegex);
      if (!regexCheck.valid) {
        return NextResponse.json(
          { error: `Invalid Brand Regex: ${regexCheck.error ?? "Malformed pattern."}` },
          { status: 400 }
        );
      }
    }

    const previousRange = resolvePreviousPeriodRange(
      startDate,
      endDate,
      rangePreset || undefined
    );

    const [
      ga4Outcome,
      prevGa4Outcome,
      gscOutcome,
      prevGscOutcome,
      sheetOutcome,
      ga4TrendOutcome,
      gscTrendOutcome,
      gscTopQueriesOutcome,
    ] = await Promise.allSettled([
      fetchGa4ClientReport(ga4PropertyId, startDate, endDate, accessToken),
      fetchGa4ClientReport(
        ga4PropertyId,
        previousRange.startDate,
        previousRange.endDate,
        accessToken
      ),
      fetchGscClientReport(
        gscSiteUrl,
        brandRegex,
        clientName,
        startDate,
        endDate,
        accessToken
      ),
      fetchGscClientReport(
        gscSiteUrl,
        brandRegex,
        clientName,
        previousRange.startDate,
        previousRange.endDate,
        accessToken
      ),
      fetchSheetClientReportDual(
        sheetTabName,
        startDate,
        endDate,
        previousRange.startDate,
        previousRange.endDate,
        accessToken
      ),
      fetchGa4DailyTrend(ga4PropertyId, startDate, endDate, accessToken),
      fetchGscDailyTrend(gscSiteUrl, startDate, endDate, accessToken),
      fetchGscTopQueries(
        gscSiteUrl,
        brandRegex,
        clientName,
        startDate,
        endDate,
        accessToken
      ),
    ]);

    const ga4Result =
      ga4Outcome.status === "fulfilled"
        ? ga4Outcome.value
        : { data: null, error: "Unexpected GA4 fetch failure." };
    const prevGa4Result =
      prevGa4Outcome.status === "fulfilled"
        ? prevGa4Outcome.value
        : { data: null, error: null };
    const gscResult =
      gscOutcome.status === "fulfilled"
        ? gscOutcome.value
        : { data: null, error: "Unexpected GSC fetch failure." };
    const prevGscResult =
      prevGscOutcome.status === "fulfilled"
        ? prevGscOutcome.value
        : { data: null, error: null };
    const sheetResult =
      sheetOutcome.status === "fulfilled"
        ? sheetOutcome.value
        : { current: null, previous: null, error: "Unexpected Master Sheet fetch failure." };

    const ga4DailyTrend =
      ga4TrendOutcome.status === "fulfilled" ? ga4TrendOutcome.value : [];
    const gscDailyTrend =
      gscTrendOutcome.status === "fulfilled" ? gscTrendOutcome.value : [];
    const gscTopQueries =
      gscTopQueriesOutcome.status === "fulfilled" ? gscTopQueriesOutcome.value : [];

    if (ga4Result.data) {
      ga4Result.data.dailyTrend = ga4DailyTrend;
    }
    if (gscResult.data) {
      gscResult.data.dailyTrend = gscDailyTrend;
      gscResult.data.topQueries = gscTopQueries;
    }

    const payload: ClientReportResponse = {
      ga4: ga4Result.data,
      gsc: gscResult.data,
      sheet: sheetResult.current,
      previous: {
        ga4: prevGa4Result.data,
        gsc: prevGscResult.data,
        sheet: sheetResult.previous,
      },
      previousRange,
      errors: {
        ga4: ga4Result.error,
        gsc: gscResult.error,
        sheet: sheetResult.error,
      },
    };

    return NextResponse.json(payload, { status: 200 });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to load client performance report.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
