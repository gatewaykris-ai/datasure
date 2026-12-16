import {
  ExtractedClaim,
  SupportedMetricType,
  parseShorthandNumber,
} from "./deck-extractor";
import { GscBrandRegexSpec, buildGscBrandRegex } from "./brand-regex";

export type AuditStatus = "MATCH" | "MISMATCH" | "UNVERIFIED_FLAGGED";
export type SourceSystem = "GA4" | "GSC" | "SHEET" | "UNSUPPORTED";

export interface ApiRequestTrace {
  method: "GET" | "POST" | "NONE";
  endpoint: string;
  dateRange: { startDate: string; endDate: string } | null;
  metrics: string[];
  filters: Record<string, unknown> | null;
  requestBody: Record<string, unknown> | null;
}

export interface RawApiResponseSummary {
  queried: boolean;
  httpStatus: number | null;
  returnedMetrics: Record<string, number | string> | null;
  note: string;
}

export interface ClaimCalculation {
  claimedValue: number | null;
  actualValue: number | null;
  diffAbsolute: number | null;
  diffPercent: number | null;
  tolerancePercent: number;
  withinTolerance: boolean | null;
  formulaText: string;
}

export interface AuditedClaim extends ExtractedClaim {
  slideNumbers?: number[];
  sourceSystem: SourceSystem;
  status: AuditStatus;
  actualValue: number | null;
  apiRequest: ApiRequestTrace;
  rawApiResponseSummary: RawApiResponseSummary;
  calculation: ClaimCalculation;
  flagReason: string | null;
}

export interface AuditSummary {
  totalClaims: number;
  matchedCount: number;
  mismatchedCount: number;
  unverifiedCount: number;
  verifiableAccuracyPercent: number | null;
  tolerancePercent: number;
}

export interface GroundedNarrative {
  executiveSummary: string;
  verifiedHighlights: string[];
  mismatchAlerts: string[];
  unverifiedWarnings: string[];
  fullMarkdown: string;
  generatedBy: "gemini" | "deterministic-fallback";
}

export interface AuditReport {
  id?: string;
  createdAt: string;
  mode: "live" | "sample";
  clientName?: string;
  deckFileName: string;
  deckTitle: string | null;
  fileType: "pdf" | "pptx" | "sample";
  slideCount: number | null;
  ga4PropertyId: string;
  gscSiteUrl: string;
  tolerancePercent: number;
  summary: AuditSummary;
  narrative: GroundedNarrative;
  claims: AuditedClaim[];
}

export interface VerificationConfig {
  ga4PropertyId: string;
  gscSiteUrl: string;
  tolerancePercent: number;
  googleAccessToken: string;
  clientName?: string;
  brandRegex?: string;
  sheetTabName?: string;
}

interface GscQueryResult {
  ok: boolean;
  httpStatus: number | null;
  clicks: number;
  impressions: number;
  ctrDecimal: number;
  ctrPercent: number;
  position: number;
  rowCount: number;
  errorMessage?: string;
}

interface Ga4QueryResult {
  ok: boolean;
  httpStatus: number | null;
  queriedMetrics: Ga4MetricName[];
  metrics: Partial<Record<Ga4MetricName, number>>;
  rowCount: number;
  errorMessage?: string;
}

interface SheetTabResult {
  ok: boolean;
  httpStatus: number | null;
  sheetId: string;
  tabName: string;
  endpoint: string;
  rows: string[][];
  errorMessage?: string;
}

type GscClassification = "BRANDED" | "NON_BRANDED" | null;
type GscBaseMetric = "clicks" | "impressions" | "ctr" | "position";
type Ga4MetricName = "sessions" | "totalUsers";

export const SHEET_METRIC_ALIASES: Partial<Record<SupportedMetricType, string[]>> = {
  sheet_keywords_pos_1: [
    "keywords ranking on 1st position",
    "#1 keywords",
    "1st position keywords",
    "keywords on 1st position",
  ],
  sheet_keywords_top_3: ["keywords in top 3", "top 3 keywords"],
  sheet_keywords_top_5: ["keywords in top 5", "top 5 keywords"],
  sheet_keywords_top_10: ["keywords in top 10", "top 10 keywords"],
  sheet_keywords_top_20: ["keywords in top 20", "top 20 keywords"],
  sheet_referring_domains: [
    "referring domains (ahrefs)",
    "referring domains",
  ],
  sheet_backlinks_created: ["backlinks created", "backlinks"],
  sheet_authority_outreach: [
    "no. of authority outreach",
    "authority outreach",
    "number of authority outreach",
  ],
  sheet_domain_rating: ["domain rating", "dr", "ahrefs dr", "domain rating (dr)"],
  sheet_domain_authority: [
    "domain authority",
    "da",
    "moz da",
    "domain authority (da)",
  ],
  sheet_desktop_page_speed: [
    "desktop page speed",
    "desktop pagespeed",
    "desktop performance score",
  ],
  sheet_mobile_page_speed: [
    "mobile page speed",
    "mobile pagespeed",
    "mobile performance score",
  ],
};

export function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function normalizeGa4PropertyId(raw: string): string {
  return raw.trim().replace(/^properties\//i, "");
}

function getSourceSystem(metricType: SupportedMetricType): SourceSystem {
  if (metricType.startsWith("gsc_")) {
    return "GSC";
  }
  if (metricType.startsWith("ga4_")) {
    return "GA4";
  }
  if (metricType.startsWith("sheet_")) {
    return "SHEET";
  }
  return "UNSUPPORTED";
}

function getMasterSheetRangeEndpoint(sheetId: string, tabName: string): string {
  const encodedRange = encodeURIComponent(`'${tabName}'!A1:ZZ50`);
  return `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodedRange}`;
}

function getQuarterHeaderForRange(startDate: string, endDate: string): string | null {
  const year = startDate.slice(0, 4);
  if (endDate.slice(0, 4) !== year) return null;
  const startMd = startDate.slice(5);
  const endMd = endDate.slice(5);

  if (startMd === "01-01" && endMd === "03-31") return `Q1 ${year}`;
  if (startMd === "04-01" && endMd === "06-30") return `Q2 ${year}`;
  if (startMd === "07-01" && endMd === "09-30") return `Q3 ${year}`;
  if (startMd === "10-01" && endMd === "12-31") return `Q4 ${year}`;
  return null;
}

export function resolveExpectedPeriodCandidates(
  startDate: string,
  endDate: string
): { candidates: string[]; displayLabel: string } {
  const exact = `${startDate} to ${endDate}`;
  const monthly =
    startDate.slice(0, 7) === endDate.slice(0, 7) ? startDate.slice(0, 7) : null;
  const quarterly = getQuarterHeaderForRange(startDate, endDate);

  const candidates = [exact];
  if (monthly) candidates.push(monthly);
  if (quarterly) candidates.push(quarterly);

  const displayLabel = monthly ?? quarterly ?? exact;
  return { candidates, displayLabel };
}

function getGscClassification(metricType: SupportedMetricType): GscClassification {
  if (metricType.startsWith("gsc_branded_")) return "BRANDED";
  if (metricType.startsWith("gsc_non_branded_")) return "NON_BRANDED";
  return null;
}

function getGscBaseMetric(metricType: SupportedMetricType): GscBaseMetric {
  if (metricType.endsWith("_clicks")) return "clicks";
  if (metricType.endsWith("_impressions")) return "impressions";
  if (metricType.endsWith("_ctr")) return "ctr";
  return "position";
}

function getGa4MetricName(metricType: SupportedMetricType): Ga4MetricName {
  return metricType === "ga4_organic_users" ? "totalUsers" : "sessions";
}

function isGa4OrganicFiltered(metricType: SupportedMetricType): boolean {
  return metricType === "ga4_organic_sessions" || metricType === "ga4_organic_users";
}

interface ResolvedGscFilter {
  dimension: "query" | "brandedClassification";
  operator: "includingRegex" | "excludingRegex" | "equals";
  expression: string;
  source: "custom_brand_regex" | "client_name_fallback" | "branded_classification";
}

function resolveGscFilterSpec(
  classification: GscClassification,
  brandRegexSpec: GscBrandRegexSpec | null
): ResolvedGscFilter | null {
  if (!classification) {
    return null;
  }

  if (brandRegexSpec) {
    return {
      dimension: "query",
      operator: classification === "BRANDED" ? "includingRegex" : "excludingRegex",
      expression: brandRegexSpec.expression,
      source: brandRegexSpec.source,
    };
  }

  return {
    dimension: "brandedClassification",
    operator: "equals",
    expression: classification,
    source: "branded_classification",
  };
}

function buildGscApiRequest(
  gscSiteUrl: string,
  metricType: SupportedMetricType,
  startDate: string,
  endDate: string,
  brandRegexSpec: GscBrandRegexSpec | null = null
): ApiRequestTrace {
  const encodedSite = encodeURIComponent(gscSiteUrl);
  const metricName = getGscBaseMetric(metricType);
  const classification = getGscClassification(metricType);
  const resolvedFilter = resolveGscFilterSpec(classification, brandRegexSpec);

  const requestBody: Record<string, unknown> = {
    startDate,
    endDate,
    dataState: "all",
  };

  if (resolvedFilter) {
    requestBody.dimensionFilterGroups = [
      {
        filters: [
          {
            dimension: resolvedFilter.dimension,
            operator: resolvedFilter.operator,
            expression: resolvedFilter.expression,
          },
        ],
      },
    ];
  }

  return {
    method: "POST",
    endpoint: `https://www.googleapis.com/webmasters/v3/sites/${encodedSite}/searchAnalytics/query`,
    dateRange: { startDate, endDate },
    metrics: [metricName],
    filters: resolvedFilter
      ? {
          dimension: resolvedFilter.dimension,
          operator: resolvedFilter.operator,
          expression: resolvedFilter.expression,
          source: resolvedFilter.source,
        }
      : null,
    requestBody,
  };
}

function buildSheetApiRequest(
  sheetId: string,
  tabName: string,
  metricType: SupportedMetricType,
  startDate: string,
  endDate: string
): ApiRequestTrace {
  const aliases = SHEET_METRIC_ALIASES[metricType] ?? [metricType];
  return {
    method: "GET",
    endpoint: getMasterSheetRangeEndpoint(sheetId, tabName),
    dateRange: startDate && endDate ? { startDate, endDate } : null,
    metrics: [aliases[0]],
    filters: { sheetTabName: tabName, range: `'${tabName}'!A1:ZZ50` },
    requestBody: null,
  };
}

function buildGa4ApiRequest(
  propertyId: string,
  metricType: SupportedMetricType,
  startDate: string,
  endDate: string,
  metricsOverride?: Ga4MetricName[]
): ApiRequestTrace {
  const cleanPropertyId = normalizeGa4PropertyId(propertyId);
  const metricNames: Ga4MetricName[] =
    metricsOverride && metricsOverride.length > 0
      ? metricsOverride
      : [getGa4MetricName(metricType)];
  const organicOnly = isGa4OrganicFiltered(metricType);

  const dimensionFilter = organicOnly
    ? {
        filter: {
          fieldName: "sessionDefaultChannelGroup",
          stringFilter: {
            matchType: "EXACT",
            value: "Organic Search",
          },
        },
      }
    : null;

  const requestBody: Record<string, unknown> = {
    dateRanges: [{ startDate, endDate }],
    metrics: metricNames.map((name) => ({ name })),
  };

  if (dimensionFilter) {
    requestBody.dimensionFilter = dimensionFilter;
  }

  return {
    method: "POST",
    endpoint: `https://analyticsdata.googleapis.com/v1beta/properties/${cleanPropertyId}:runReport`,
    dateRange: { startDate, endDate },
    metrics: metricNames,
    filters: dimensionFilter
      ? { sessionDefaultChannelGroup: "Organic Search" }
      : null,
    requestBody,
  };
}

function buildSkippedRequestTrace(
  claim: ExtractedClaim,
  config: VerificationConfig
): ApiRequestTrace {
  const sourceSystem = getSourceSystem(claim.metricType);
  if (
    sourceSystem === "GSC" &&
    config.gscSiteUrl.trim() &&
    claim.startDate &&
    claim.endDate
  ) {
    return buildGscApiRequest(
      config.gscSiteUrl.trim(),
      claim.metricType,
      claim.startDate,
      claim.endDate
    );
  }
  if (sourceSystem === "SHEET") {
    const masterSheetId = process.env.MASTER_METRICS_SHEET_ID?.trim() ?? "";
    const tabName = config.sheetTabName?.trim() || config.clientName?.trim() || "";
    if (masterSheetId && tabName) {
      return buildSheetApiRequest(
        masterSheetId,
        tabName,
        claim.metricType,
        claim.startDate ?? "",
        claim.endDate ?? ""
      );
    }
  }
  if (
    sourceSystem === "GA4" &&
    config.ga4PropertyId.trim() &&
    claim.startDate &&
    claim.endDate
  ) {
    return buildGa4ApiRequest(
      config.ga4PropertyId.trim(),
      claim.metricType,
      claim.startDate,
      claim.endDate
    );
  }

  return {
    method: "NONE",
    endpoint: "Not queried (missing supported metric, date range, or property/site context)",
    dateRange:
      claim.startDate && claim.endDate
        ? { startDate: claim.startDate, endDate: claim.endDate }
        : null,
    metrics: [claim.metricType],
    filters: null,
    requestBody: null,
  };
}

/**
 * Computes comparison math and assigns MATCH / MISMATCH against the user's tolerance %.
 */
export function evaluateClaimCalculation(
  claimedValue: number,
  actualValue: number,
  tolerancePercent: number,
  unit: ExtractedClaim["unit"]
): { status: "MATCH" | "MISMATCH"; calculation: ClaimCalculation; flagReason: string | null } {
  const diffAbsolute = roundTo(claimedValue - actualValue, unit === "percent" ? 4 : 2);
  let diffPercent: number | null = null;
  let withinTolerance = false;

  if (actualValue === 0) {
    if (claimedValue === 0) {
      diffPercent = 0;
      withinTolerance = true;
    } else {
      diffPercent = null;
      withinTolerance = false;
    }
  } else {
    diffPercent = roundTo(
      (Math.abs(claimedValue - actualValue) / Math.abs(actualValue)) * 100,
      2
    );
    withinTolerance = diffPercent <= tolerancePercent;
  }

  const unitSuffix = unit === "percent" ? "%" : "";
  const formulaText =
    actualValue === 0
      ? claimedValue === 0
        ? `claimed (${claimedValue}${unitSuffix}) == actual (0${unitSuffix}) -> 0% diff (within ${tolerancePercent}% tolerance)`
        : `actual is 0${unitSuffix} while slide claimed ${claimedValue}${unitSuffix} -> cannot match within ${tolerancePercent}% tolerance`
      : `|${claimedValue}${unitSuffix} - ${actualValue}${unitSuffix}| / ${actualValue}${unitSuffix} * 100 = ${diffPercent}% (tolerance: <= ${tolerancePercent}%)`;

  return {
    status: withinTolerance ? "MATCH" : "MISMATCH",
    calculation: {
      claimedValue,
      actualValue,
      diffAbsolute,
      diffPercent,
      tolerancePercent,
      withinTolerance,
      formulaText,
    },
    flagReason: withinTolerance
      ? null
      : `Claimed ${claimedValue}${unitSuffix} differs from verified source value ${actualValue}${unitSuffix} by ${
          diffPercent !== null ? `${diffPercent}%` : "an unbounded %"
        }, exceeding the ${tolerancePercent}% tolerance.`,
  };
}

export async function queryGscAggregate(
  gscSiteUrl: string,
  startDate: string,
  endDate: string,
  classification: GscClassification,
  brandRegexSpec: GscBrandRegexSpec | null,
  accessToken: string
): Promise<GscQueryResult> {
  const endpoint = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(
    gscSiteUrl
  )}/searchAnalytics/query`;

  const resolvedFilter = resolveGscFilterSpec(classification, brandRegexSpec);
  const requestBody: Record<string, unknown> = {
    startDate,
    endDate,
    dataState: "all",
  };
  if (resolvedFilter) {
    requestBody.dimensionFilterGroups = [
      {
        filters: [
          {
            dimension: resolvedFilter.dimension,
            operator: resolvedFilter.operator,
            expression: resolvedFilter.expression,
          },
        ],
      },
    ];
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
        // Keep raw error text if response is not JSON
      }
      return {
        ok: false,
        httpStatus: response.status,
        clicks: 0,
        impressions: 0,
        ctrDecimal: 0,
        ctrPercent: 0,
        position: 0,
        rowCount: 0,
        errorMessage: `GSC API HTTP ${response.status}: ${detail}`,
      };
    }

    const data = (await response.json()) as {
      rows?: Array<{
        clicks?: number;
        impressions?: number;
        ctr?: number;
        position?: number;
      }>;
    };

    const row = data.rows?.[0];
    const clicks = row?.clicks ?? 0;
    const impressions = row?.impressions ?? 0;
    const ctrDecimal = row?.ctr ?? 0;
    const ctrPercent = roundTo(ctrDecimal * 100, 4);
    const position = row?.position !== undefined ? roundTo(row.position, 2) : 0;

    return {
      ok: true,
      httpStatus: response.status,
      clicks,
      impressions,
      ctrDecimal,
      ctrPercent,
      position,
      rowCount: data.rows?.length ?? 0,
    };
  } catch (error) {
    return {
      ok: false,
      httpStatus: null,
      clicks: 0,
      impressions: 0,
      ctrDecimal: 0,
      ctrPercent: 0,
      position: 0,
      rowCount: 0,
      errorMessage:
        error instanceof Error
          ? `GSC network error: ${error.message}`
          : "Unknown GSC network error",
    };
  }
}

export async function queryMasterSheetTab(
  sheetId: string,
  tabName: string,
  accessToken: string
): Promise<SheetTabResult> {
  const endpoint = getMasterSheetRangeEndpoint(sheetId, tabName);

  try {
    const response = await fetch(endpoint, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      const errorText = await response.text();
      let detail = errorText;
      try {
        const parsed = JSON.parse(errorText) as { error?: { message?: string } };
        detail = parsed.error?.message ?? errorText;
      } catch {
        // Keep raw error text if response is not JSON
      }
      let friendlyError = `Google Sheets API HTTP ${response.status} for tab '${tabName}': ${detail}`;
      if (response.status === 401) {
        friendlyError = `Google Sheets API HTTP 401 for tab '${tabName}': Session expired or missing Google Sheets permission — Sign out and Sign in with Google again.`;
      } else if (response.status === 403) {
        friendlyError = `Google Sheets API HTTP 403 for tab '${tabName}': Permission denied on Master Sheet (${detail}).`;
      } else if (response.status === 404) {
        friendlyError = `Google Sheets API HTTP 404 for tab '${tabName}': Master Sheet not found (${detail}).`;
      }
      return {
        ok: false,
        httpStatus: response.status,
        sheetId,
        tabName,
        endpoint,
        rows: [],
        errorMessage: friendlyError,
      };
    }

    const data = (await response.json()) as {
      values?: string[][];
    };

    return {
      ok: true,
      httpStatus: response.status,
      sheetId,
      tabName,
      endpoint,
      rows: Array.isArray(data.values) ? data.values : [],
    };
  } catch (error) {
    return {
      ok: false,
      httpStatus: null,
      sheetId,
      tabName,
      endpoint,
      rows: [],
      errorMessage:
        error instanceof Error
          ? `Google Sheets network error for tab '${tabName}': ${error.message}`
          : `Unknown Google Sheets network error for tab '${tabName}'`,
    };
  }
}

async function queryGa4BatchedMetrics(
  propertyId: string,
  metricNames: Ga4MetricName[],
  organicOnly: boolean,
  startDate: string,
  endDate: string,
  accessToken: string
): Promise<Ga4QueryResult> {
  const representativeMetricType: SupportedMetricType = organicOnly
    ? "ga4_organic_sessions"
    : "ga4_sessions";
  const trace = buildGa4ApiRequest(
    propertyId,
    representativeMetricType,
    startDate,
    endDate,
    metricNames
  );

  try {
    const response = await fetch(trace.endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(trace.requestBody),
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      const errorText = await response.text();
      let detail = errorText;
      try {
        const parsed = JSON.parse(errorText) as { error?: { message?: string } };
        detail = parsed.error?.message ?? errorText;
      } catch {
        // Keep raw error text if response is not JSON
      }
      return {
        ok: false,
        httpStatus: response.status,
        queriedMetrics: metricNames,
        metrics: {},
        rowCount: 0,
        errorMessage: `GA4 API HTTP ${response.status}: ${detail}`,
      };
    }

    const data = (await response.json()) as {
      rows?: Array<{
        metricValues?: Array<{ value?: string }>;
      }>;
    };

    const metricValues = data.rows?.[0]?.metricValues ?? [];
    const parsedMetrics: Partial<Record<Ga4MetricName, number>> = {};

    metricNames.forEach((name, idx) => {
      const rawValue = metricValues[idx]?.value ?? "0";
      const parsedValue = Number(rawValue);
      parsedMetrics[name] = Number.isFinite(parsedValue) ? parsedValue : 0;
    });

    return {
      ok: true,
      httpStatus: response.status,
      queriedMetrics: metricNames,
      metrics: parsedMetrics,
      rowCount: data.rows?.length ?? 0,
    };
  } catch (error) {
    return {
      ok: false,
      httpStatus: null,
      queriedMetrics: metricNames,
      metrics: {},
      rowCount: 0,
      errorMessage:
        error instanceof Error
          ? `GA4 network error: ${error.message}`
          : "Unknown GA4 network error",
    };
  }
}

function makeUnverifiedClaim(
  claim: ExtractedClaim,
  config: VerificationConfig,
  reason: string,
  rawSummaryOverride?: RawApiResponseSummary
): AuditedClaim {
  return {
    ...claim,
    sourceSystem: getSourceSystem(claim.metricType),
    status: "UNVERIFIED_FLAGGED",
    actualValue: null,
    apiRequest: buildSkippedRequestTrace(claim, config),
    rawApiResponseSummary: rawSummaryOverride ?? {
      queried: false,
      httpStatus: null,
      returnedMetrics: null,
      note: reason,
    },
    calculation: {
      claimedValue: claim.claimedValue,
      actualValue: null,
      diffAbsolute: null,
      diffPercent: null,
      tolerancePercent: config.tolerancePercent,
      withinTolerance: null,
      formulaText: `Not evaluated: ${reason}`,
    },
    flagReason: reason,
  };
}

function buildGscAuditedClaimFromResult(
  claim: ExtractedClaim,
  config: VerificationConfig,
  gscResult: GscQueryResult,
  brandRegexSpec: GscBrandRegexSpec | null = null
): AuditedClaim {
  const cleanGscUrl = config.gscSiteUrl.trim();
  const classification = getGscClassification(claim.metricType);
  const baseMetric = getGscBaseMetric(claim.metricType);
  const resolvedFilter = resolveGscFilterSpec(classification, brandRegexSpec);

  if (!gscResult.ok) {
    const brandedHint =
      resolvedFilter?.dimension === "query"
        ? ` (query ${resolvedFilter.operator}="${resolvedFilter.expression}")`
        : classification
        ? ` Note: GSC brandedClassification (${classification}) requires an eligible property and date ranges on/after 2026-02-21.`
        : "";
    const reason = `${gscResult.errorMessage ?? "Google Search Console lookup failed."}${brandedHint}`;
    return makeUnverifiedClaim(claim, config, reason, {
      queried: true,
      httpStatus: gscResult.httpStatus,
      returnedMetrics: null,
      note: reason,
    });
  }

  if (gscResult.rowCount === 0 && classification) {
    const reason =
      resolvedFilter?.dimension === "query"
        ? `GSC returned an empty result (0 rows) for query ${resolvedFilter.operator}="${resolvedFilter.expression}" (${claim.startDate} to ${claim.endDate}). Verify the client's Brand Regex or date range.`
        : `GSC returned an empty result (0 rows) for brandedClassification=${classification} (${claim.startDate} to ${claim.endDate}). Branded/Non-Branded classification data is unavailable for dates before 2026-02-21 or on ineligible properties.`;
    return makeUnverifiedClaim(claim, config, reason, {
      queried: true,
      httpStatus: gscResult.httpStatus,
      returnedMetrics: {
        rowCount: 0,
        brandedClassification: classification,
        ...(resolvedFilter?.dimension === "query"
          ? {
              queryFilterOperator: resolvedFilter.operator,
              queryBrandRegex: resolvedFilter.expression,
              brandRegexSource: resolvedFilter.source,
            }
          : {}),
      },
      note: reason,
    });
  }

  if (gscResult.rowCount === 0 && baseMetric === "position") {
    const reason = `GSC returned 0 rows for ${claim.startDate} to ${claim.endDate}, so average keyword position cannot be determined.`;
    return makeUnverifiedClaim(claim, config, reason, {
      queried: true,
      httpStatus: gscResult.httpStatus,
      returnedMetrics: { rowCount: 0 },
      note: reason,
    });
  }

  const actualValue =
    baseMetric === "clicks"
      ? gscResult.clicks
      : baseMetric === "impressions"
      ? gscResult.impressions
      : baseMetric === "ctr"
      ? gscResult.ctrPercent
      : gscResult.position;

  const evalUnit = baseMetric === "ctr" ? "percent" : claim.unit;
  const evaluation = evaluateClaimCalculation(
    claim.claimedValue ?? 0,
    actualValue,
    config.tolerancePercent,
    evalUnit
  );

  const apiRequest = buildGscApiRequest(
    cleanGscUrl,
    claim.metricType,
    claim.startDate ?? "",
    claim.endDate ?? "",
    brandRegexSpec
  );

  const returnedMetrics: Record<string, number | string> = {
    clicks: gscResult.clicks,
    impressions: gscResult.impressions,
    ctrDecimal: gscResult.ctrDecimal,
    ctrPercentConverted: `${gscResult.ctrPercent}%`,
    position: gscResult.position,
  };
  if (classification) {
    returnedMetrics.brandedClassification = classification;
  }
  if (resolvedFilter?.dimension === "query") {
    returnedMetrics.queryFilterOperator = resolvedFilter.operator;
    returnedMetrics.queryBrandRegex = resolvedFilter.expression;
    returnedMetrics.brandRegexSource = resolvedFilter.source;
  }

  const filterNote =
    resolvedFilter?.dimension === "query"
      ? ` (query ${resolvedFilter.operator}="${resolvedFilter.expression}")`
      : classification
      ? ` (brandedClassification=${classification})`
      : "";

  const note =
    gscResult.rowCount === 0
      ? "GSC returned 0 rows for this date range (interpreted as 0)."
      : baseMetric === "ctr"
      ? `GSC returned decimal ctr=${gscResult.ctrDecimal}, converted to ${gscResult.ctrPercent}% (* 100) for comparison${filterNote}.`
      : baseMetric === "position"
      ? `GSC average keyword position=${gscResult.position} for ${claim.startDate} to ${claim.endDate}${filterNote}.`
      : `GSC aggregate totals returned for ${claim.startDate} to ${claim.endDate}${filterNote}.`;

  return {
    ...claim,
    unit: evalUnit,
    sourceSystem: "GSC",
    status: evaluation.status,
    actualValue,
    apiRequest,
    rawApiResponseSummary: {
      queried: true,
      httpStatus: gscResult.httpStatus,
      returnedMetrics,
      note,
    },
    calculation: evaluation.calculation,
    flagReason: evaluation.flagReason,
  };
}

function buildSheetAuditedClaimFromResult(
  claim: ExtractedClaim,
  config: VerificationConfig,
  sheetResult: SheetTabResult
): AuditedClaim {
  if (!sheetResult.ok) {
    const reason =
      sheetResult.errorMessage ??
      `Failed to read Master Sheet tab '${sheetResult.tabName}'.`;
    return makeUnverifiedClaim(claim, config, reason, {
      queried: true,
      httpStatus: sheetResult.httpStatus,
      returnedMetrics: null,
      note: reason,
    });
  }

  const rows = sheetResult.rows;
  if (rows.length === 0) {
    const reason = `Sheet tab '${sheetResult.tabName}' is empty.`;
    return makeUnverifiedClaim(claim, config, reason, {
      queried: true,
      httpStatus: sheetResult.httpStatus,
      returnedMetrics: null,
      note: reason,
    });
  }

  const headerRow = rows[0] ?? [];
  const { candidates, displayLabel } = resolveExpectedPeriodCandidates(
    claim.startDate ?? "",
    claim.endDate ?? ""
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
    const reason = `Column '${displayLabel}' not found in Sheet tab '${sheetResult.tabName}'.`;
    return makeUnverifiedClaim(claim, config, reason, {
      queried: true,
      httpStatus: sheetResult.httpStatus,
      returnedMetrics: {
        tabName: sheetResult.tabName,
        expectedColumn: displayLabel,
      },
      note: reason,
    });
  }

  const aliases = SHEET_METRIC_ALIASES[claim.metricType] ?? [claim.metricLabel.toLowerCase()];
  let matchedRowIdx = -1;
  let matchedRowLabel = "";

  for (let r = 1; r < rows.length; r++) {
    const colA = String(rows[r]?.[0] ?? "").trim();
    const normalizedColA = colA.toLowerCase();
    if (aliases.includes(normalizedColA)) {
      matchedRowIdx = r;
      matchedRowLabel = colA;
      break;
    }
  }

  if (matchedRowIdx === -1) {
    const reason = `Metric row '${aliases[0]}' not found in Column A of Sheet tab '${sheetResult.tabName}'.`;
    return makeUnverifiedClaim(claim, config, reason, {
      queried: true,
      httpStatus: sheetResult.httpStatus,
      returnedMetrics: {
        tabName: sheetResult.tabName,
        column: matchedHeader,
      },
      note: reason,
    });
  }

  const rawCell = String(rows[matchedRowIdx]?.[matchedColIdx] ?? "").trim();
  const parsedValue = rawCell ? parseShorthandNumber(rawCell) : null;

  if (parsedValue === null) {
    const reason = `Cell for '${matchedRowLabel}' in column '${matchedHeader}' is empty or not numeric in Sheet tab '${sheetResult.tabName}'.`;
    return makeUnverifiedClaim(claim, config, reason, {
      queried: true,
      httpStatus: sheetResult.httpStatus,
      returnedMetrics: {
        tabName: sheetResult.tabName,
        column: matchedHeader,
        row: matchedRowLabel,
        rawCellValue: rawCell || "(empty)",
      },
      note: reason,
    });
  }

  const evaluation = evaluateClaimCalculation(
    claim.claimedValue ?? 0,
    parsedValue,
    config.tolerancePercent,
    "count"
  );

  const apiRequest = buildSheetApiRequest(
    sheetResult.sheetId,
    sheetResult.tabName,
    claim.metricType,
    claim.startDate ?? "",
    claim.endDate ?? ""
  );

  return {
    ...claim,
    unit: "count",
    sourceSystem: "SHEET",
    status: evaluation.status,
    actualValue: parsedValue,
    apiRequest,
    rawApiResponseSummary: {
      queried: true,
      httpStatus: sheetResult.httpStatus,
      returnedMetrics: {
        tabName: sheetResult.tabName,
        column: matchedHeader,
        row: matchedRowLabel,
        rawCellValue: rawCell,
        parsedValue,
      },
      note: `Master Sheet tab '${sheetResult.tabName}', row '${matchedRowLabel}', column '${matchedHeader}' = ${rawCell}.`,
    },
    calculation: evaluation.calculation,
    flagReason: evaluation.flagReason,
  };
}

function buildGa4AuditedClaimFromResult(
  claim: ExtractedClaim,
  config: VerificationConfig,
  ga4Result: Ga4QueryResult
): AuditedClaim {
  const cleanPropertyId = normalizeGa4PropertyId(config.ga4PropertyId);
  const ga4MetricName = getGa4MetricName(claim.metricType);
  const channelFilter = isGa4OrganicFiltered(claim.metricType)
    ? "Organic Search"
    : "All Channels";

  if (!ga4Result.ok) {
    const reason = ga4Result.errorMessage ?? "GA4 Data API lookup failed.";
    return makeUnverifiedClaim(claim, config, reason, {
      queried: true,
      httpStatus: ga4Result.httpStatus,
      returnedMetrics: null,
      note: reason,
    });
  }

  const metricValue = ga4Result.metrics[ga4MetricName] ?? 0;

  const evaluation = evaluateClaimCalculation(
    claim.claimedValue ?? 0,
    metricValue,
    config.tolerancePercent,
    claim.unit
  );

  const apiRequest = buildGa4ApiRequest(
    cleanPropertyId,
    claim.metricType,
    claim.startDate ?? "",
    claim.endDate ?? "",
    ga4Result.queriedMetrics
  );

  const returnedMetrics: Record<string, number | string> = {
    channelFilter,
  };
  for (const name of ga4Result.queriedMetrics) {
    returnedMetrics[name] = ga4Result.metrics[name] ?? 0;
  }

  return {
    ...claim,
    sourceSystem: "GA4",
    status: evaluation.status,
    actualValue: metricValue,
    apiRequest,
    rawApiResponseSummary: {
      queried: true,
      httpStatus: ga4Result.httpStatus,
      returnedMetrics,
      note:
        ga4Result.rowCount === 0
          ? `GA4 runReport returned 0 rows for this date range (interpreted as 0 ${ga4MetricName}).`
          : `GA4 Data API v1beta runReport returned ${ga4MetricName}=${metricValue} (${channelFilter}).`,
    },
    calculation: evaluation.calculation,
    flagReason: evaluation.flagReason,
  };
}

/**
 * Cross-validates every extracted claim against live GA4 Data API and
 * Google Search Console Search Analytics API in parallel, deduplicating
 * identical date-range/filter queries into single batched API requests.
 */
export async function verifyClaimsLive(
  claims: ExtractedClaim[],
  config: VerificationConfig
): Promise<AuditedClaim[]> {
  const cleanPropertyId = normalizeGa4PropertyId(config.ga4PropertyId);
  const cleanGscUrl = config.gscSiteUrl.trim();
  const accessToken = config.googleAccessToken.trim();
  const brandRegexSpec = buildGscBrandRegex(config.brandRegex, config.clientName);
  const masterSheetId = process.env.MASTER_METRICS_SHEET_ID?.trim() ?? "";
  const effectiveSheetTab =
    config.sheetTabName?.trim() || config.clientName?.trim() || "";

  // 1. Collect unique GSC, GA4, and Master Sheet query plans
  const gscPlans = new Map<
    string,
    { classification: GscClassification; startDate: string; endDate: string }
  >();
  const ga4Plans = new Map<
    string,
    {
      organicOnly: boolean;
      startDate: string;
      endDate: string;
      metrics: Set<Ga4MetricName>;
    }
  >();
  let needsSheetLookup = false;

  for (const claim of claims) {
    if (
      !claim.isVerifiable ||
      claim.claimedValue === null ||
      !claim.startDate ||
      !claim.endDate ||
      !accessToken
    ) {
      continue;
    }

    const sourceSystem = getSourceSystem(claim.metricType);
    if (sourceSystem === "SHEET") {
      if (masterSheetId && effectiveSheetTab) {
        needsSheetLookup = true;
      }
    } else if (sourceSystem === "GSC" && cleanGscUrl) {
      const classification = getGscClassification(claim.metricType);
      const filterKey =
        classification && brandRegexSpec
          ? `${classification}:${brandRegexSpec.expression}`
          : classification ?? "ALL";
      const key = `${cleanGscUrl}|${filterKey}|${claim.startDate}|${claim.endDate}`;
      if (!gscPlans.has(key)) {
        gscPlans.set(key, {
          classification,
          startDate: claim.startDate,
          endDate: claim.endDate,
        });
      }
    } else if (sourceSystem === "GA4" && cleanPropertyId) {
      const organicOnly = isGa4OrganicFiltered(claim.metricType);
      const metricName = getGa4MetricName(claim.metricType);
      const key = `${cleanPropertyId}|${organicOnly ? "ORGANIC" : "ALL"}|${claim.startDate}|${claim.endDate}`;
      const existing = ga4Plans.get(key);
      if (existing) {
        existing.metrics.add(metricName);
      } else {
        ga4Plans.set(key, {
          organicOnly,
          startDate: claim.startDate,
          endDate: claim.endDate,
          metrics: new Set([metricName]),
        });
      }
    }
  }

  // 2. Execute all unique GSC, GA4 & Master Sheet requests simultaneously via Promise.all
  const gscResults = new Map<string, GscQueryResult>();
  const ga4Results = new Map<string, Ga4QueryResult>();
  let sheetResult: SheetTabResult | null = null;

  const gscPromises = Array.from(gscPlans.entries()).map(async ([key, plan]) => {
    const res = await queryGscAggregate(
      cleanGscUrl,
      plan.startDate,
      plan.endDate,
      plan.classification,
      plan.classification ? brandRegexSpec : null,
      accessToken
    );
    gscResults.set(key, res);
  });

  const ga4Promises = Array.from(ga4Plans.entries()).map(async ([key, plan]) => {
    const res = await queryGa4BatchedMetrics(
      cleanPropertyId,
      Array.from(plan.metrics),
      plan.organicOnly,
      plan.startDate,
      plan.endDate,
      accessToken
    );
    ga4Results.set(key, res);
  });

  const sheetPromise = needsSheetLookup
    ? queryMasterSheetTab(masterSheetId, effectiveSheetTab, accessToken).then(
        (res) => {
          sheetResult = res;
        }
      )
    : Promise.resolve();

  await Promise.all([...gscPromises, ...ga4Promises, sheetPromise]);

  // 3. Map every claim synchronously to its cached API result
  return claims.map((claim) => {
    const sourceSystem = getSourceSystem(claim.metricType);

    if (
      !claim.isVerifiable ||
      claim.claimedValue === null ||
      !claim.startDate ||
      !claim.endDate
    ) {
      return makeUnverifiedClaim(
        claim,
        config,
        claim.unverifiableReason ??
          "Claim lacks a supported metric mapping, numeric value, or unambiguous YYYY-MM-DD dates."
      );
    }

    if (!accessToken) {
      return makeUnverifiedClaim(
        claim,
        config,
        "Google OAuth access token missing. Please sign in with Google to verify live GA4, GSC, and Master Sheet data."
      );
    }

    if (sourceSystem === "SHEET") {
      if (!masterSheetId) {
        return makeUnverifiedClaim(
          claim,
          config,
          "MASTER_METRICS_SHEET_ID is not configured on the server."
        );
      }
      if (!effectiveSheetTab) {
        return makeUnverifiedClaim(
          claim,
          config,
          "Master Sheet tab name is missing for this client."
        );
      }
      if (!sheetResult) {
        return makeUnverifiedClaim(
          claim,
          config,
          `Google Sheet result missing for tab '${effectiveSheetTab}'.`
        );
      }
      return buildSheetAuditedClaimFromResult(claim, config, sheetResult);
    }

    if (sourceSystem === "GSC") {
      if (!cleanGscUrl) {
        return makeUnverifiedClaim(
          claim,
          config,
          "Google Search Console Site URL was not provided in configuration."
        );
      }

      const classification = getGscClassification(claim.metricType);
      const filterKey =
        classification && brandRegexSpec
          ? `${classification}:${brandRegexSpec.expression}`
          : classification ?? "ALL";
      const key = `${cleanGscUrl}|${filterKey}|${claim.startDate}|${claim.endDate}`;
      const gscResult = gscResults.get(key);
      if (!gscResult) {
        return makeUnverifiedClaim(
          claim,
          config,
          "Google Search Console result missing for this query."
        );
      }
      return buildGscAuditedClaimFromResult(
        claim,
        config,
        gscResult,
        classification ? brandRegexSpec : null
      );
    }

    if (sourceSystem === "GA4") {
      if (!cleanPropertyId) {
        return makeUnverifiedClaim(
          claim,
          config,
          "GA4 Property ID was not provided in configuration."
        );
      }

      const organicOnly = isGa4OrganicFiltered(claim.metricType);
      const key = `${cleanPropertyId}|${organicOnly ? "ORGANIC" : "ALL"}|${claim.startDate}|${claim.endDate}`;
      const ga4Result = ga4Results.get(key);
      if (!ga4Result) {
        return makeUnverifiedClaim(
          claim,
          config,
          "GA4 Data API result missing for this query."
        );
      }
      return buildGa4AuditedClaimFromResult(claim, config, ga4Result);
    }

    return makeUnverifiedClaim(
      claim,
      config,
      "Unsupported metric type — only GA4, Google Search Console, and PageSpeed Insights metrics are verified."
    );
  });
}

/**
 * Cross-validates extracted claims from an uploaded QBR deck against
 * Scoopshop's Q4 2026 (2026-10-01 to 2026-12-31) mock GA4 & GSC actuals
 * for Demo Mode without requiring live Google OAuth credentials.
 */
export function verifyClaimsWithScoopshopMock(
  claims: ExtractedClaim[],
  config: VerificationConfig
): AuditedClaim[] {
  const scoopshopOverallGsc: GscQueryResult = {
    ok: true,
    httpStatus: 200,
    clicks: 141920,
    impressions: 3945000,
    ctrDecimal: 0.036,
    ctrPercent: 3.6,
    position: 9.6,
    rowCount: 1,
  };

  const scoopshopBrandedGsc: GscQueryResult = {
    ok: true,
    httpStatus: 200,
    clicks: 68120,
    impressions: 482500,
    ctrDecimal: 0.1412,
    ctrPercent: 14.12,
    position: 2.0,
    rowCount: 1,
  };

  const scoopshopNonBrandedGsc: GscQueryResult = {
    ok: true,
    httpStatus: 200,
    clicks: 64800,
    impressions: 3462500,
    ctrDecimal: 0.0187,
    ctrPercent: 1.87,
    position: 11.4,
    rowCount: 1,
  };

  const scoopshopOrganicUsersGa4: Ga4QueryResult = {
    ok: true,
    httpStatus: 200,
    queriedMetrics: ["totalUsers"],
    metrics: { totalUsers: 83850 },
    rowCount: 1,
  };

  return claims.map((claim) => {
    const sourceSystem = getSourceSystem(claim.metricType);

    if (
      !claim.isVerifiable ||
      claim.claimedValue === null ||
      !claim.startDate ||
      !claim.endDate
    ) {
      return makeUnverifiedClaim(
        claim,
        config,
        claim.unverifiableReason ??
          "Claim lacks a supported metric mapping, numeric value, or unambiguous YYYY-MM-DD dates."
      );
    }

    if (sourceSystem === "GSC") {
      const classification = getGscClassification(claim.metricType);
      const mockGscResult =
        classification === "BRANDED"
          ? scoopshopBrandedGsc
          : classification === "NON_BRANDED"
          ? scoopshopNonBrandedGsc
          : scoopshopOverallGsc;

      return buildGscAuditedClaimFromResult(claim, config, mockGscResult);
    }

    if (sourceSystem === "GA4") {
      if (claim.metricType === "ga4_organic_users") {
        return buildGa4AuditedClaimFromResult(
          claim,
          config,
          scoopshopOrganicUsersGa4
        );
      }

      return makeUnverifiedClaim(
        claim,
        config,
        `Scoopshop Demo mock dataset only verifies GA4 Organic Users (totalUsers), not ${claim.metricType}.`
      );
    }

    return makeUnverifiedClaim(
      claim,
      config,
      "Unsupported metric type — only GA4 and Google Search Console metrics are verified."
    );
  });
}

/**
 * Groups claims sharing the exact same metricType, dateRange (startDate + endDate),
 * and numeric claimedValue, merging exact duplicates into a single record with
 * a sorted, deduplicated `slideNumbers` array. Conflicting values for the same
 * metric/date range remain separate rows so discrepancies are caught.
 */
export function deduplicateAuditedClaims(claims: AuditedClaim[]): AuditedClaim[] {
  const grouped = new Map<string, AuditedClaim>();

  for (const claim of claims) {
    const labelKey =
      claim.metricType === "unsupported_metric"
        ? `|${claim.metricLabel.trim().toLowerCase()}`
        : "";
    const valueKey =
      claim.claimedValue !== null
        ? String(claim.claimedValue)
        : `null:${claim.rawValueText.trim().toLowerCase()}`;
    const key = `${claim.metricType}${labelKey}|${claim.startDate ?? "null"}|${
      claim.endDate ?? "null"
    }|${valueKey}`;

    const incomingSlides =
      claim.slideNumbers && claim.slideNumbers.length > 0
        ? claim.slideNumbers
        : [claim.slideNumber];

    const existing = grouped.get(key);
    if (!existing) {
      const sortedSlides = Array.from(new Set(incomingSlides)).sort((a, b) => a - b);
      grouped.set(key, {
        ...claim,
        slideNumber: sortedSlides[0] ?? claim.slideNumber,
        slideNumbers: sortedSlides,
      });
    } else {
      const mergedSlides = Array.from(
        new Set([...(existing.slideNumbers ?? [existing.slideNumber]), ...incomingSlides])
      ).sort((a, b) => a - b);
      grouped.set(key, {
        ...existing,
        slideNumber: mergedSlides[0] ?? existing.slideNumber,
        slideNumbers: mergedSlides,
      });
    }
  }

  return Array.from(grouped.values()).sort(
    (a, b) =>
      a.slideNumber - b.slideNumber ||
      a.metricType.localeCompare(b.metricType) ||
      (a.claimedValue ?? 0) - (b.claimedValue ?? 0)
  );
}

export function summarizeAuditClaims(
  claims: AuditedClaim[],
  tolerancePercent: number
): AuditSummary {
  const totalClaims = claims.length;
  const matchedCount = claims.filter((c) => c.status === "MATCH").length;
  const mismatchedCount = claims.filter((c) => c.status === "MISMATCH").length;
  const unverifiedCount = claims.filter(
    (c) => c.status === "UNVERIFIED_FLAGGED"
  ).length;

  const verifiableChecked = matchedCount + mismatchedCount;
  const verifiableAccuracyPercent =
    verifiableChecked > 0
      ? roundTo((matchedCount / verifiableChecked) * 100, 1)
      : null;

  return {
    totalClaims,
    matchedCount,
    mismatchedCount,
    unverifiedCount,
    verifiableAccuracyPercent,
    tolerancePercent,
  };
}

/**
 * Deterministic grounded narrative builder used as a safe fallback if Gemini
 * narrative generation is unavailable or fails. Strictly separates verified
 * MATCH facts from MISMATCH corrections and UNVERIFIED_FLAGGED warnings.
 */
export function buildDeterministicNarrative(
  claims: AuditedClaim[],
  summary: AuditSummary,
  deckName: string
): GroundedNarrative {
  const matched = claims.filter((c) => c.status === "MATCH");
  const mismatched = claims.filter((c) => c.status === "MISMATCH");
  const unverified = claims.filter((c) => c.status === "UNVERIFIED_FLAGGED");

  const executiveSummary =
    `Fact-check audit completed for "${deckName}" across ${summary.totalClaims} extracted claim(s) ` +
    `with a ±${summary.tolerancePercent}% rounding tolerance: ` +
    `${summary.matchedCount} verified match(es), ${summary.mismatchedCount} mismatch(es) requiring correction, ` +
    `and ${summary.unverifiedCount} unverified/flagged claim(s) excluded from factual reporting.`;

  const formatPeriod = (c: AuditedClaim): string =>
    c.startDate && c.endDate
      ? `${c.startDate} to ${c.endDate}`
      : c.dateRangeText;

  const formatSlides = (c: AuditedClaim): string =>
    c.slideNumbers && c.slideNumbers.length > 1
      ? `Slides ${c.slideNumbers.join(", ")}`
      : `Slide ${c.slideNumber}`;

  const verifiedHighlights =
    matched.length > 0
      ? matched.map((c) => {
          const unitSuffix = c.unit === "percent" ? "%" : "";
          return `${formatSlides(c)} — ${c.metricLabel} (${formatPeriod(c)}): Verified at ${c.actualValue}${unitSuffix} in ${c.sourceSystem} (slide claimed ${c.rawValueText}).`;
        })
      : ["No claims could be verified as matching live GA4, Search Console, or Master Sheet records."];

  const mismatchAlerts = mismatched.map((c) => {
    const unitSuffix = c.unit === "percent" ? "%" : "";
    const diffText =
      c.calculation.diffPercent !== null
        ? `${c.calculation.diffPercent}% variance`
        : "unbounded variance";
    return `${formatSlides(c)} — ${c.metricLabel} (${formatPeriod(c)}): Deck claimed ${c.claimedValue}${unitSuffix}, but ${c.sourceSystem} recorded ${c.actualValue}${unitSuffix} (${diffText}). Update deck before client delivery.`;
  });

  const unverifiedWarnings = unverified.map(
    (c) =>
      `${formatSlides(c)} — ${c.metricLabel} (${c.rawValueText}): UNVERIFIED — ${
        c.flagReason ?? "Cannot be verified against GA4 or GSC."
      } Do not present as verified data.`
  );

  const lines: string[] = [
    "### Executive Fact-Check Summary",
    executiveSummary,
    "",
    "### Verified Performance Facts (Approved for Client QBR)",
    ...verifiedHighlights.map((item) => `- ${item}`),
  ];

  if (mismatchAlerts.length > 0) {
    lines.push(
      "",
      "### Data Mismatches (Fix Before Sending to Client)",
      ...mismatchAlerts.map((item) => `- ${item}`)
    );
  }

  if (unverifiedWarnings.length > 0) {
    lines.push(
      "",
      "### Unverified Claims & Action Items (Do Not State as Fact)",
      ...unverifiedWarnings.map((item) => `- ${item}`)
    );
  }

  return {
    executiveSummary,
    verifiedHighlights,
    mismatchAlerts,
    unverifiedWarnings,
    fullMarkdown: lines.join("\n"),
    generatedBy: "deterministic-fallback",
  };
}

/**
 * Generates a fact-checked QBR narrative strictly grounded in the audited
 * claim results. Uses deterministic grounded assembly so `/api/audit` avoids
 * a second sequential LLM call and stays well under Vercel serverless timeouts.
 */
export async function generateGroundedNarrative(
  claims: AuditedClaim[],
  summary: AuditSummary,
  deckName: string
): Promise<GroundedNarrative> {
  return buildDeterministicNarrative(claims, summary, deckName);
}

/**
 * Builds a realistic sample QBR audit demonstrating MATCH, MISMATCH,
 * and UNVERIFIED_FLAGGED claims with full GA4/GSC API traceability.
 */
export async function buildSampleAuditReport(
  ga4PropertyIdInput: string,
  gscSiteUrlInput: string,
  tolerancePercent: number
): Promise<AuditReport> {
  const ga4PropertyId = normalizeGa4PropertyId(ga4PropertyIdInput) || "384920145";
  const gscSiteUrl = gscSiteUrlInput.trim() || "sc-domain:acme-commerce.com";

  interface SampleFixture {
    claim: ExtractedClaim;
    mockGscResult?: GscQueryResult;
    mockGa4Result?: Ga4QueryResult;
  }

  const overallQ3Gsc: GscQueryResult = {
    ok: true,
    httpStatus: 200,
    clicks: 14120,
    impressions: 441250,
    ctrDecimal: 0.032,
    ctrPercent: 3.2,
    position: 11.52,
    rowCount: 1,
  };

  const brandedQ3Gsc: GscQueryResult = {
    ok: true,
    httpStatus: 200,
    clicks: 6180,
    impressions: 58400,
    ctrDecimal: 0.10582,
    ctrPercent: 10.582,
    position: 2.1,
    rowCount: 1,
  };

  const nonBrandedQ3Gsc: GscQueryResult = {
    ok: true,
    httpStatus: 200,
    clicks: 7940,
    impressions: 382850,
    ctrDecimal: 0.02074,
    ctrPercent: 2.074,
    position: 13.4,
    rowCount: 1,
  };

  const fixtures: SampleFixture[] = [
    {
      claim: {
        id: "sample-1",
        slideNumber: 2,
        claimText: "Google Search Console delivered 14.2K organic clicks in Q3 2026.",
        metricLabel: "GSC Organic Clicks",
        metricType: "gsc_clicks",
        rawValueText: "14.2K",
        claimedValue: 14200,
        unit: "count",
        startDate: "2026-07-01",
        endDate: "2026-09-30",
        dateRangeText: "Q3 2026 (Jul 1 – Sep 30, 2026)",
        isVerifiable: true,
        unverifiableReason: null,
      },
      mockGscResult: overallQ3Gsc,
    },
    {
      claim: {
        id: "sample-2",
        slideNumber: 2,
        claimText: "Search impressions reached 440K across Q3 2026.",
        metricLabel: "GSC Search Impressions",
        metricType: "gsc_impressions",
        rawValueText: "440K",
        claimedValue: 440000,
        unit: "count",
        startDate: "2026-07-01",
        endDate: "2026-09-30",
        dateRangeText: "Q3 2026 (Jul 1 – Sep 30, 2026)",
        isVerifiable: true,
        unverifiableReason: null,
      },
      mockGscResult: overallQ3Gsc,
    },
    {
      claim: {
        id: "sample-3",
        slideNumber: 3,
        claimText: "Average Search CTR climbed to 4.8% during Q3 2026.",
        metricLabel: "GSC Average CTR",
        metricType: "gsc_ctr",
        rawValueText: "4.8%",
        claimedValue: 4.8,
        unit: "percent",
        startDate: "2026-07-01",
        endDate: "2026-09-30",
        dateRangeText: "Q3 2026 (Jul 1 – Sep 30, 2026)",
        isVerifiable: true,
        unverifiableReason: null,
      },
      mockGscResult: overallQ3Gsc,
    },
    {
      claim: {
        id: "sample-4",
        slideNumber: 3,
        claimText: "Sitewide average keyword position improved to 11.4 in Q3 2026.",
        metricLabel: "GSC Average Position",
        metricType: "gsc_position",
        rawValueText: "11.4",
        claimedValue: 11.4,
        unit: "count",
        startDate: "2026-07-01",
        endDate: "2026-09-30",
        dateRangeText: "Q3 2026 (Jul 1 – Sep 30, 2026)",
        isVerifiable: true,
        unverifiableReason: null,
      },
      mockGscResult: overallQ3Gsc,
    },
    {
      claim: {
        id: "sample-5",
        slideNumber: 4,
        claimText: "Branded search queries generated 6.2K clicks in Q3 2026.",
        metricLabel: "GSC Branded Clicks",
        metricType: "gsc_branded_clicks",
        rawValueText: "6.2K",
        claimedValue: 6200,
        unit: "count",
        startDate: "2026-07-01",
        endDate: "2026-09-30",
        dateRangeText: "Q3 2026 (Jul 1 – Sep 30, 2026)",
        isVerifiable: true,
        unverifiableReason: null,
      },
      mockGscResult: brandedQ3Gsc,
    },
    {
      claim: {
        id: "sample-6",
        slideNumber: 4,
        claimText: "Non-branded SEO clicks surged to 9.8K in Q3 2026.",
        metricLabel: "GSC Non-Branded Clicks",
        metricType: "gsc_non_branded_clicks",
        rawValueText: "9.8K",
        claimedValue: 9800,
        unit: "count",
        startDate: "2026-07-01",
        endDate: "2026-09-30",
        dateRangeText: "Q3 2026 (Jul 1 – Sep 30, 2026)",
        isVerifiable: true,
        unverifiableReason: null,
      },
      mockGscResult: nonBrandedQ3Gsc,
    },
    {
      claim: {
        id: "sample-7",
        slideNumber: 5,
        claimText: "Organic Search generated 28.5K sessions in GA4 for Q3 2026.",
        metricLabel: "GA4 Organic Search Sessions",
        metricType: "ga4_organic_sessions",
        rawValueText: "28.5K",
        claimedValue: 28500,
        unit: "count",
        startDate: "2026-07-01",
        endDate: "2026-09-30",
        dateRangeText: "Q3 2026 (Jul 1 – Sep 30, 2026)",
        isVerifiable: true,
        unverifiableReason: null,
      },
      mockGa4Result: {
        ok: true,
        httpStatus: 200,
        queriedMetrics: ["sessions", "totalUsers"],
        metrics: { sessions: 28640, totalUsers: 21580 },
        rowCount: 1,
      },
    },
    {
      claim: {
        id: "sample-8",
        slideNumber: 5,
        claimText: "Organic Search reached 21.4K total users in GA4 during Q3 2026.",
        metricLabel: "GA4 Organic Search Users",
        metricType: "ga4_organic_users",
        rawValueText: "21.4K",
        claimedValue: 21400,
        unit: "count",
        startDate: "2026-07-01",
        endDate: "2026-09-30",
        dateRangeText: "Q3 2026 (Jul 1 – Sep 30, 2026)",
        isVerifiable: true,
        unverifiableReason: null,
      },
      mockGa4Result: {
        ok: true,
        httpStatus: 200,
        queriedMetrics: ["sessions", "totalUsers"],
        metrics: { sessions: 28640, totalUsers: 21580 },
        rowCount: 1,
      },
    },
    {
      claim: {
        id: "sample-9",
        slideNumber: 5,
        claimText: "Total site sessions hit 65,000 in Q3 2026.",
        metricLabel: "GA4 Total Sessions",
        metricType: "ga4_sessions",
        rawValueText: "65,000",
        claimedValue: 65000,
        unit: "count",
        startDate: "2026-07-01",
        endDate: "2026-09-30",
        dateRangeText: "Q3 2026 (Jul 1 – Sep 30, 2026)",
        isVerifiable: true,
        unverifiableReason: null,
      },
      mockGa4Result: {
        ok: true,
        httpStatus: 200,
        queriedMetrics: ["sessions"],
        metrics: { sessions: 52400 },
        rowCount: 1,
      },
    },
    {
      claim: {
        id: "sample-10",
        slideNumber: 6,
        claimText: "Mobile PageSpeed Performance score improved to 94/100 in Q3 2026.",
        metricLabel: "PageSpeed Performance Score",
        metricType: "unsupported_metric",
        rawValueText: "94",
        claimedValue: 94,
        unit: "count",
        startDate: "2026-07-01",
        endDate: "2026-09-30",
        dateRangeText: "Q3 2026 (Jul 1 – Sep 30, 2026)",
        isVerifiable: false,
        unverifiableReason:
          "Unsupported metric: PageSpeed Insights is excluded from verification (only GA4 & GSC are audited).",
      },
    },
    {
      claim: {
        id: "sample-11",
        slideNumber: 7,
        claimText: "Branded search impressions reached 42K in January 2026.",
        metricLabel: "GSC Branded Impressions",
        metricType: "gsc_branded_impressions",
        rawValueText: "42K",
        claimedValue: 42000,
        unit: "count",
        startDate: "2026-01-01",
        endDate: "2026-01-31",
        dateRangeText: "January 2026 (Jan 1 – Jan 31, 2026)",
        isVerifiable: true,
        unverifiableReason: null,
      },
      mockGscResult: {
        ok: true,
        httpStatus: 200,
        clicks: 0,
        impressions: 0,
        ctrDecimal: 0,
        ctrPercent: 0,
        position: 0,
        rowCount: 0,
      },
    },
  ];

  const config: VerificationConfig = {
    ga4PropertyId,
    gscSiteUrl,
    tolerancePercent,
    googleAccessToken: "sample-demo-mode",
  };

  const auditedClaims: AuditedClaim[] = fixtures.map(
    ({ claim, mockGscResult, mockGa4Result }) => {
      if (
        !claim.isVerifiable ||
        claim.claimedValue === null ||
        !claim.startDate ||
        !claim.endDate
      ) {
        return makeUnverifiedClaim(
          claim,
          config,
          claim.unverifiableReason ?? "Claim cannot be verified."
        );
      }

      if (mockGscResult) {
        return buildGscAuditedClaimFromResult(claim, config, mockGscResult);
      }

      return buildGa4AuditedClaimFromResult(
        claim,
        config,
        mockGa4Result ?? {
          ok: true,
          httpStatus: 200,
          queriedMetrics: ["sessions"],
          metrics: { sessions: 0 },
          rowCount: 0,
        }
      );
    }
  );

  const summary = summarizeAuditClaims(auditedClaims, tolerancePercent);
  const deckFileName = "Acme-Commerce-Q3-2026-QBR-Sample.pdf";
  const deckTitle = "Acme Commerce — Q3 2026 SEO Performance Review (Sample Demo)";
  const narrative = await generateGroundedNarrative(
    auditedClaims,
    summary,
    deckFileName
  );

  return {
    createdAt: new Date().toISOString(),
    mode: "sample",
    deckFileName,
    deckTitle,
    fileType: "sample",
    slideCount: 7,
    ga4PropertyId,
    gscSiteUrl,
    tolerancePercent,
    summary,
    narrative,
    claims: auditedClaims,
  };
}
