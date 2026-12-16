import { GoogleGenAI, Schema, ThinkingLevel, Type } from "@google/genai";
import { ParsedSlide, parsePptxSlides } from "./pptx-parser";

export { parsePptxSlides };
export type { ParsedSlide };

export const GEMINI_EXTRACTION_MODEL = "gemini-3.5-flash-lite";
export const GEMINI_FALLBACK_MODEL = "gemini-3.1-flash-lite";
const SINGLE_CALL_SLIDE_LIMIT = 15;
const LARGE_DECK_BATCH_SIZE = 10;
const MAX_BATCH_CONCURRENCY = 2;
const RETRY_DELAYS_MS = [1500, 3000] as const;

export type SupportedMetricType =
  | "gsc_clicks"
  | "gsc_impressions"
  | "gsc_ctr"
  | "gsc_position"
  | "gsc_branded_clicks"
  | "gsc_branded_impressions"
  | "gsc_branded_ctr"
  | "gsc_non_branded_clicks"
  | "gsc_non_branded_impressions"
  | "gsc_non_branded_ctr"
  | "ga4_sessions"
  | "ga4_organic_sessions"
  | "ga4_organic_users"
  | "sheet_keywords_pos_1"
  | "sheet_keywords_top_3"
  | "sheet_keywords_top_5"
  | "sheet_keywords_top_10"
  | "sheet_keywords_top_20"
  | "sheet_referring_domains"
  | "sheet_backlinks_created"
  | "sheet_authority_outreach"
  | "sheet_domain_rating"
  | "sheet_domain_authority"
  | "sheet_desktop_page_speed"
  | "sheet_mobile_page_speed"
  | "unsupported_metric";

export type ClaimUnit = "count" | "percent" | "unknown";

export interface ExtractedClaim {
  id: string;
  slideNumber: number;
  claimText: string;
  metricLabel: string;
  metricType: SupportedMetricType;
  rawValueText: string;
  claimedValue: number | null;
  unit: ClaimUnit;
  startDate: string | null;
  endDate: string | null;
  dateRangeText: string;
  isVerifiable: boolean;
  unverifiableReason: string | null;
}

export interface DeckExtractionResult {
  fileName: string;
  fileType: "pdf" | "pptx";
  slideCount: number | null;
  deckTitle: string | null;
  claims: ExtractedClaim[];
}

export interface DeckInput {
  buffer: Buffer;
  fileName: string;
  mimeType?: string;
}

const VALID_METRIC_TYPES: ReadonlySet<SupportedMetricType> = new Set([
  "gsc_clicks",
  "gsc_impressions",
  "gsc_ctr",
  "gsc_position",
  "gsc_branded_clicks",
  "gsc_branded_impressions",
  "gsc_branded_ctr",
  "gsc_non_branded_clicks",
  "gsc_non_branded_impressions",
  "gsc_non_branded_ctr",
  "ga4_sessions",
  "ga4_organic_sessions",
  "ga4_organic_users",
  "sheet_keywords_pos_1",
  "sheet_keywords_top_3",
  "sheet_keywords_top_5",
  "sheet_keywords_top_10",
  "sheet_keywords_top_20",
  "sheet_referring_domains",
  "sheet_backlinks_created",
  "sheet_authority_outreach",
  "sheet_domain_rating",
  "sheet_domain_authority",
  "sheet_desktop_page_speed",
  "sheet_mobile_page_speed",
  "unsupported_metric",
]);

const VALID_UNITS: ReadonlySet<ClaimUnit> = new Set([
  "count",
  "percent",
  "unknown",
]);

const EXTRACTION_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    deckTitle: {
      type: Type.STRING,
      nullable: true,
      description: "Title of the QBR presentation if visible, otherwise null.",
    },
    claims: {
      type: Type.ARRAY,
      description: "All metric claims extracted from the presentation slides.",
      items: {
        type: Type.OBJECT,
        properties: {
          slideNumber: {
            type: Type.INTEGER,
            description: "1-based slide or PDF page number where the claim appears.",
          },
          claimText: {
            type: Type.STRING,
            description: "Exact or concise statement of the metric claim from the slide.",
          },
          metricLabel: {
            type: Type.STRING,
            description: "Human-readable metric name as presented on the slide.",
          },
          metricType: {
            type: Type.STRING,
            format: "enum",
            enum: [
              "gsc_clicks",
              "gsc_impressions",
              "gsc_ctr",
              "gsc_position",
              "gsc_branded_clicks",
              "gsc_branded_impressions",
              "gsc_branded_ctr",
              "gsc_non_branded_clicks",
              "gsc_non_branded_impressions",
              "gsc_non_branded_ctr",
              "ga4_sessions",
              "ga4_organic_sessions",
              "ga4_organic_users",
              "sheet_keywords_pos_1",
              "sheet_keywords_top_3",
              "sheet_keywords_top_5",
              "sheet_keywords_top_10",
              "sheet_keywords_top_20",
              "sheet_referring_domains",
              "sheet_backlinks_created",
              "sheet_authority_outreach",
              "sheet_domain_rating",
              "sheet_domain_authority",
              "sheet_desktop_page_speed",
              "sheet_mobile_page_speed",
              "unsupported_metric",
            ],
            description:
              "Canonical metric classification for GA4, GSC, or Master Google Sheet lookup.",
          },
          rawValueText: {
            type: Type.STRING,
            description: "The raw numeric expression as written on the slide (e.g. '14.2K', '3.4%').",
          },
          claimedValue: {
            type: Type.NUMBER,
            nullable: true,
            description:
              "Normalized numeric value (e.g. 14200 for '14.2K', 3.4 for '3.4%'), or null if absent.",
          },
          unit: {
            type: Type.STRING,
            format: "enum",
            enum: ["count", "percent", "unknown"],
            description: "Unit of the claimedValue.",
          },
          startDate: {
            type: Type.STRING,
            nullable: true,
            description: "Start date in YYYY-MM-DD format if unambiguous, otherwise null.",
          },
          endDate: {
            type: Type.STRING,
            nullable: true,
            description: "End date in YYYY-MM-DD format if unambiguous, otherwise null.",
          },
          dateRangeText: {
            type: Type.STRING,
            description: "Date range text found on the slide or deck, or 'Not specified'.",
          },
          isVerifiable: {
            type: Type.BOOLEAN,
            description:
              "False if metricType is unsupported_metric, claimedValue is null, or startDate/endDate are missing.",
          },
          unverifiableReason: {
            type: Type.STRING,
            nullable: true,
            description: "Short reason when isVerifiable is false, otherwise null.",
          },
        },
        required: [
          "slideNumber",
          "claimText",
          "metricLabel",
          "metricType",
          "rawValueText",
          "claimedValue",
          "unit",
          "startDate",
          "endDate",
          "dateRangeText",
          "isVerifiable",
          "unverifiableReason",
        ],
      },
    },
  },
  required: ["deckTitle", "claims"],
};

const EXTRACTION_PROMPT = `You are a strict, deterministic SEO agency QBR (Quarterly Business Review) data auditor.
Extract ONLY headline/KPI performance claims from the presentation slides into structured JSON.

Follow these strict extraction rules:
1. EXTRACT ONLY these headline/KPI performance claims:
   - GA4 metrics:
     * "ga4_sessions": Total website sessions / GA4 sessions across all traffic.
     * "ga4_organic_sessions": Organic search sessions in GA4 / SEO sessions.
     * "ga4_organic_users": Organic search users / total users from Organic Search in GA4.
   - Google Search Console (GSC) metrics:
     * "gsc_clicks": Overall Google Search Console clicks.
     * "gsc_impressions": Overall Google Search Console impressions.
     * "gsc_ctr": Overall Google Search Console click-through rate (CTR).
     * "gsc_position": Overall Google Search Console average search/keyword position (numeric, e.g. 8.4).
     * "gsc_branded_clicks": Branded search clicks in GSC.
     * "gsc_branded_impressions": Branded search impressions in GSC.
     * "gsc_branded_ctr": Branded search CTR in GSC.
     * "gsc_non_branded_clicks": Non-branded search clicks in GSC.
     * "gsc_non_branded_impressions": Non-branded search impressions in GSC.
     * "gsc_non_branded_ctr": Non-branded search CTR in GSC.
   - Master Google Sheet metrics (Keyword Rankings, Authority & Tech):
     * "sheet_keywords_pos_1": Keywords Ranking on 1st Position / #1 Keywords.
     * "sheet_keywords_top_3": Keywords in Top 3.
     * "sheet_keywords_top_5": Keywords in Top 5.
     * "sheet_keywords_top_10": Keywords in Top 10.
     * "sheet_keywords_top_20": Keywords in Top 20.
     * "sheet_referring_domains": Referring Domains (Ahrefs) / Referring Domains.
     * "sheet_backlinks_created": Backlinks created.
     * "sheet_authority_outreach": No. of Authority Outreach.
     * "sheet_domain_rating": Domain Rating / DR.
     * "sheet_domain_authority": Domain Authority / DA.
     * "sheet_desktop_page_speed": Desktop Page Speed.
     * "sheet_mobile_page_speed": Mobile Page Speed.
   - Explicit unsupported business/offline claims:
     * "unsupported_metric": ONLY explicit offline/POS revenue or non-GA4/GSC/Sheet business metrics (e.g., "$185,000 offline POS retail sales") stated as a QBR performance result.

2. EXPLICITLY IGNORE AND DO NOT EXTRACT:
   - Slide numbers, page numbers, calendar dates, quarters, or reporting period headers.
   - Targets, goals, benchmarks, forecasts, or budgets (e.g., "Target: 150K", "Goal CTR 4%").
   - YoY / QoQ / MoM percentage growth or change deltas (e.g., "+18% YoY", "-4.2% QoQ", "up 12%").
   - Table sub-rows, chart labels, or summary bullets that repeat a KPI metric and value already reported on the same slide.
   - Decorative numbers, percentages without a supported KPI metric, or individual keyword ranking rows (e.g., a single keyword's clicks or position in a top-keywords table).

3. Slide numbers & normalization:
   - Record the exact 1-based slideNumber (from --- SLIDE N --- markers for PPTX, or 1-based page number for PDF).
   - When keyword ranking claims appear as fractions like "44/ 315" or "88 / 315", extract ONLY the numerator (44, 88) as the numeric claimedValue.
   - Normalize shorthand to plain numbers: "14.2K" -> 14200, "1.3K" -> 1300, "1.5M" -> 1500000, "12,340" -> 12340, "$185,000" -> 185000, "92/100" -> 92.
   - Convert percentages to plain percentage points: "3.6%" -> 3.6 (and set unit to "percent").

4. Dates & verifiability:
   - Set startDate and endDate to "YYYY-MM-DD" when clear (e.g., "Q3 2026" -> "2026-07-01" to "2026-09-30"; "November 2026" -> "2026-11-01" to "2026-11-30"). Use Slide 1 reporting period dates if a slide clearly covers the same period.
   - If the date range or year is missing/ambiguous, set both startDate and endDate to null.
   - Set isVerifiable to false whenever metricType is "unsupported_metric", claimedValue is null, or startDate/endDate is null, with a brief unverifiableReason.`;

function detectDeckFileType(fileName: string, mimeType?: string): "pdf" | "pptx" {
  const lowerName = fileName.toLowerCase().trim();
  const lowerMime = (mimeType ?? "").toLowerCase().trim();

  if (lowerName.endsWith(".ppt") || lowerMime === "application/vnd.ms-powerpoint") {
    throw new Error(
      "Legacy .ppt files are not supported. Please export or save your presentation as .pptx or .pdf and upload it again."
    );
  }

  if (lowerName.endsWith(".pdf") || lowerMime === "application/pdf") {
    return "pdf";
  }

  if (
    lowerName.endsWith(".pptx") ||
    lowerMime ===
      "application/vnd.openxmlformats-officedocument.presentationml.presentation"
  ) {
    return "pptx";
  }

  throw new Error(
    `Unsupported file type for "${fileName}". Please upload a .pdf or .pptx QBR deck.`
  );
}

function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;

  const [year, month, day] = trimmed.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/**
 * Fallback shorthand parser in case a numeric string like "14.2K" or "3.4%"
 * needs deterministic normalization.
 */
export function parseShorthandNumber(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw !== "string") return null;

  const cleaned = raw.trim().replace(/,/g, "");
  const fractionMatch = cleaned.match(
    /^(-?\d+(?:\.\d+)?)\s*([kmb])?\s*\/\s*\d+(?:\.\d+)?\s*([kmb])?$/i
  );
  if (fractionMatch) {
    const numerator = parseFloat(fractionMatch[1]);
    if (!Number.isFinite(numerator)) return null;
    const suffix = (fractionMatch[2] ?? "").toLowerCase();
    if (suffix === "k") return numerator * 1_000;
    if (suffix === "m") return numerator * 1_000_000;
    if (suffix === "b") return numerator * 1_000_000_000;
    return numerator;
  }

  const match = cleaned.match(/^(-?\d+(?:\.\d+)?)\s*([kmb%])?$/i);
  if (!match) return null;

  const base = parseFloat(match[1]);
  if (!Number.isFinite(base)) return null;

  const suffix = (match[2] ?? "").toLowerCase();
  if (suffix === "k") return base * 1_000;
  if (suffix === "m") return base * 1_000_000;
  if (suffix === "b") return base * 1_000_000_000;
  return base;
}

function normalizeClaim(raw: Record<string, unknown>, index: number): ExtractedClaim {
  const rawMetricType = String(raw.metricType ?? "unsupported_metric");
  const metricType: SupportedMetricType = VALID_METRIC_TYPES.has(
    rawMetricType as SupportedMetricType
  )
    ? (rawMetricType as SupportedMetricType)
    : "unsupported_metric";

  const isCtrMetric =
    metricType === "gsc_ctr" ||
    metricType === "gsc_branded_ctr" ||
    metricType === "gsc_non_branded_ctr";

  const rawUnit = String(raw.unit ?? "unknown");
  const unit: ClaimUnit = isCtrMetric
    ? "percent"
    : VALID_UNITS.has(rawUnit as ClaimUnit)
    ? (rawUnit as ClaimUnit)
    : "unknown";

  const slideNumber =
    typeof raw.slideNumber === "number" && Number.isFinite(raw.slideNumber) && raw.slideNumber >= 1
      ? Math.round(raw.slideNumber)
      : 1;

  const rawValueText =
    typeof raw.rawValueText === "string" && raw.rawValueText.trim().length > 0
      ? raw.rawValueText.trim()
      : "N/A";

  const claimedValue =
    parseShorthandNumber(raw.claimedValue) ??
    (rawValueText !== "N/A" ? parseShorthandNumber(rawValueText) : null);

  let startDate: string | null = isValidIsoDate(raw.startDate)
    ? (raw.startDate as string).trim()
    : null;
  let endDate: string | null = isValidIsoDate(raw.endDate)
    ? (raw.endDate as string).trim()
    : null;

  if (startDate && endDate && startDate > endDate) {
    startDate = null;
    endDate = null;
  }

  let unverifiableReason =
    typeof raw.unverifiableReason === "string" && raw.unverifiableReason.trim().length > 0
      ? raw.unverifiableReason.trim()
      : null;

  let isVerifiable = true;

  if (metricType === "unsupported_metric") {
    isVerifiable = false;
    unverifiableReason ??=
      "Metric is not mapped to a supported GA4, Google Search Console, or Master Sheet metric.";
  } else if (claimedValue === null) {
    isVerifiable = false;
    unverifiableReason ??= "No numeric claimed value could be extracted from this claim.";
  } else if (!startDate || !endDate) {
    isVerifiable = false;
    unverifiableReason ??=
      "Missing or ambiguous date range (cannot query GA4/GSC/Sheet without exact YYYY-MM-DD dates).";
  }

  if (isVerifiable) {
    unverifiableReason = null;
  }

  return {
    id: `claim-${slideNumber}-${index + 1}`,
    slideNumber,
    claimText:
      typeof raw.claimText === "string" && raw.claimText.trim().length > 0
        ? raw.claimText.trim()
        : `${String(raw.metricLabel ?? "Metric")}: ${rawValueText}`,
    metricLabel:
      typeof raw.metricLabel === "string" && raw.metricLabel.trim().length > 0
        ? raw.metricLabel.trim()
        : "Unspecified Metric",
    metricType,
    rawValueText,
    claimedValue,
    unit,
    startDate,
    endDate,
    dateRangeText:
      typeof raw.dateRangeText === "string" && raw.dateRangeText.trim().length > 0
        ? raw.dateRangeText.trim()
        : "Not specified",
    isVerifiable,
    unverifiableReason,
  };
}

function getGeminiApiKey(): string {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === "your_gemini_api_key_here") {
    throw new Error(
      "GEMINI_API_KEY is not configured. Please add your Gemini API key to .env.local and restart the dev server."
    );
  }
  return apiKey;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type RetryableGeminiStatus = 429 | 500 | 503;

function getRetryableGeminiStatus(error: unknown): RetryableGeminiStatus | null {
  if (!error || typeof error !== "object") return null;
  const errObj = error as { status?: unknown; message?: unknown; cause?: unknown };
  const status = typeof errObj.status === "number" ? errObj.status : null;
  const msg = typeof errObj.message === "string" ? errObj.message : "";
  const upperMsg = msg.toUpperCase();

  if (status === 429 || msg.includes("429") || upperMsg.includes("RESOURCE_EXHAUSTED")) {
    return 429;
  }
  if (
    status === 503 ||
    msg.includes("503") ||
    upperMsg.includes("UNAVAILABLE") ||
    upperMsg.includes("OVERLOADED")
  ) {
    return 503;
  }
  if (status === 500 || msg.includes("500") || upperMsg.includes("INTERNAL")) {
    return 500;
  }
  if (errObj.cause) {
    return getRetryableGeminiStatus(errObj.cause);
  }
  return null;
}

function formatGeminiError(
  error: unknown,
  lastRetryStatus: RetryableGeminiStatus | null
): Error {
  const status = lastRetryStatus ?? getRetryableGeminiStatus(error);
  if (status === 429) {
    return new Error(
      "Gemini API rate limit reached (HTTP 429). Please wait a few seconds and click Run Fact Check again."
    );
  }
  if (status === 503) {
    return new Error(
      "Gemini AI service is temporarily busy (HTTP 503). Please try again in a few seconds."
    );
  }
  if (status === 500) {
    return new Error(
      "Gemini AI service encountered a temporary internal error (HTTP 500). Please try again."
    );
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error;
  }
  return new Error("Gemini claim extraction failed unexpectedly. Please try again.");
}

export async function generateGeminiJsonWithRetry(params: {
  contents: Array<Record<string, unknown>>;
  responseSchema: Schema;
  maxOutputTokens?: number;
}): Promise<string> {
  const ai = new GoogleGenAI({ apiKey: getGeminiApiKey() });
  const { contents, responseSchema, maxOutputTokens } = params;

  const generateWithSchema = async (model: string): Promise<string | undefined> => {
    const response = await ai.models.generateContent({
      model,
      contents,
      config: {
        temperature: 0,
        seed: 42,
        responseMimeType: "application/json",
        responseSchema,
        ...(maxOutputTokens ? { maxOutputTokens } : {}),
        ...(model.startsWith("gemini-3")
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } }
          : {}),
      },
    });
    return response.text?.trim();
  };

  let responseText: string | undefined;
  let lastRetryStatus: RetryableGeminiStatus | null = null;
  let primaryFailedError: unknown = null;

  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    try {
      responseText = await generateWithSchema(GEMINI_EXTRACTION_MODEL);
      primaryFailedError = null;
      break;
    } catch (error) {
      primaryFailedError = error;
      const retryStatus = getRetryableGeminiStatus(error);
      if (retryStatus) {
        lastRetryStatus = retryStatus;
      }
      if (retryStatus && attempt < RETRY_DELAYS_MS.length) {
        const delayMs = RETRY_DELAYS_MS[attempt];
        console.warn(
          `[gemini-json] ${GEMINI_EXTRACTION_MODEL} returned HTTP ${retryStatus} (attempt ${
            attempt + 1
          }/${RETRY_DELAYS_MS.length + 1}); retrying in ${delayMs}ms.`
        );
        await sleep(delayMs);
        continue;
      }
      break;
    }
  }

  if (primaryFailedError) {
    const finalStatus =
      getRetryableGeminiStatus(primaryFailedError) ?? lastRetryStatus;
    if (finalStatus === 503 || finalStatus === 500) {
      console.warn(
        `[gemini-json] ${GEMINI_EXTRACTION_MODEL} exhausted retries with HTTP ${finalStatus}; falling back to ${GEMINI_FALLBACK_MODEL}.`
      );
      try {
        responseText = await generateWithSchema(GEMINI_FALLBACK_MODEL);
      } catch (fallbackError) {
        const fallbackStatus = getRetryableGeminiStatus(fallbackError);
        throw formatGeminiError(fallbackError, fallbackStatus ?? finalStatus);
      }
    } else {
      throw formatGeminiError(primaryFailedError, finalStatus);
    }
  }

  if (!responseText) {
    throw new Error("Gemini returned an empty JSON response.");
  }

  return responseText;
}

async function runGeminiExtraction(
  _ai: GoogleGenAI,
  contents: Array<Record<string, unknown>>
): Promise<{ deckTitle: string | null; rawClaims: Array<Record<string, unknown>> }> {
  const responseText = await generateGeminiJsonWithRetry({
    contents,
    responseSchema: EXTRACTION_RESPONSE_SCHEMA,
  });

  let parsed: { deckTitle?: unknown; claims?: unknown };
  try {
    parsed = JSON.parse(responseText) as { deckTitle?: unknown; claims?: unknown };
  } catch {
    throw new Error("Gemini returned malformed JSON during deck claim extraction.");
  }

  const rawClaims = Array.isArray(parsed.claims)
    ? parsed.claims.filter(
        (item): item is Record<string, unknown> =>
          Boolean(item && typeof item === "object")
      )
    : [];

  const deckTitle =
    typeof parsed.deckTitle === "string" && parsed.deckTitle.trim().length > 0
      ? parsed.deckTitle.trim()
      : null;

  return { deckTitle, rawClaims };
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runNext(): Promise<void> {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await worker(items[idx]);
    }
  }

  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runNext()));
  return results;
}

/**
 * Deterministically deduplicates claims by (slideNumber + normalizedMetric + numericValue)
 * and sorts by slideNumber so repeated runs yield identical claim counts and scores.
 */
function deduplicateAndSortClaims(
  rawClaims: Array<Record<string, unknown>>
): ExtractedClaim[] {
  const normalized = rawClaims.map((item, idx) => normalizeClaim(item, idx));
  const seenKeys = new Set<string>();
  const deduped: ExtractedClaim[] = [];

  for (const claim of normalized) {
    const normalizedMetric =
      claim.metricType === "unsupported_metric"
        ? `unsupported:${claim.metricLabel.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`
        : claim.metricType;
    const valueKey =
      claim.claimedValue !== null ? String(claim.claimedValue) : "null";
    const key = `${claim.slideNumber}|${normalizedMetric}|${valueKey}`;

    if (seenKeys.has(key)) {
      continue;
    }
    seenKeys.add(key);
    deduped.push(claim);
  }

  deduped.sort(
    (a, b) =>
      a.slideNumber - b.slideNumber ||
      a.metricType.localeCompare(b.metricType) ||
      (a.claimedValue ?? 0) - (b.claimedValue ?? 0)
  );

  return deduped.map((claim, idx) => ({
    ...claim,
    id: `claim-${claim.slideNumber}-${idx + 1}`,
  }));
}

/**
 * Extracts structured claims from pre-parsed .pptx slides.
 * Sends all filtered digit-containing slides in a single Gemini call for decks
 * with <= 15 numeric slides (avoiding 429 burst limits), or chunks larger decks
 * with at most 2 concurrent calls.
 */
export async function extractClaimsFromSlides(params: {
  slides: ParsedSlide[];
  fileName: string;
  totalSlideCount?: number;
}): Promise<DeckExtractionResult> {
  const { slides, fileName, totalSlideCount } = params;
  const nonEmptySlides = slides.filter((s) => s.text.trim().length > 0);
  if (nonEmptySlides.length === 0) {
    throw new Error(
      "No readable text was found inside this .pptx presentation. If the slides are flattened images, please export the deck as a .pdf and upload it instead."
    );
  }

  const slideCount = totalSlideCount ?? slides.length;
  const numericSlides = nonEmptySlides.filter((s) => /\d/.test(s.text));

  if (numericSlides.length === 0) {
    return {
      fileName,
      fileType: "pptx",
      slideCount,
      deckTitle: null,
      claims: [],
    };
  }

  const ai = new GoogleGenAI({ apiKey: getGeminiApiKey() });
  const coverContext =
    nonEmptySlides[0]?.slideNumber === 1 ? nonEmptySlides[0].text : null;

  if (numericSlides.length <= SINGLE_CALL_SLIDE_LIMIT) {
    const includesSlide1 = numericSlides.some((s) => s.slideNumber === 1);
    const contextBlock =
      !includesSlide1 && coverContext
        ? `\n\nDECK COVER CONTEXT (for deck title and reporting period dates ONLY — do NOT extract claims from this context):\n${coverContext}`
        : "";

    const slideIndexedText = numericSlides
      .map((slide) => `--- SLIDE ${slide.slideNumber} ---\n${slide.text}`)
      .join("\n\n");

    const { deckTitle, rawClaims } = await runGeminiExtraction(ai, [
      {
        text: `${EXTRACTION_PROMPT}${contextBlock}\n\nPRESENTATION SLIDES:\n${slideIndexedText}`,
      },
    ]);

    return {
      fileName,
      fileType: "pptx",
      slideCount,
      deckTitle,
      claims: deduplicateAndSortClaims(rawClaims),
    };
  }

  const batches: ParsedSlide[][] = [];
  for (let i = 0; i < numericSlides.length; i += LARGE_DECK_BATCH_SIZE) {
    batches.push(numericSlides.slice(i, i + LARGE_DECK_BATCH_SIZE));
  }

  const batchResults = await mapWithConcurrency(
    batches,
    MAX_BATCH_CONCURRENCY,
    async (batch) => {
      const includesSlide1 = batch.some((s) => s.slideNumber === 1);
      const contextBlock =
        !includesSlide1 && coverContext
          ? `\n\nDECK COVER CONTEXT (for deck title and reporting period dates ONLY — do NOT extract claims from this context):\n${coverContext}`
          : "";

      const slideIndexedText = batch
        .map((slide) => `--- SLIDE ${slide.slideNumber} ---\n${slide.text}`)
        .join("\n\n");

      return runGeminiExtraction(ai, [
        {
          text: `${EXTRACTION_PROMPT}${contextBlock}\n\nPRESENTATION SLIDES:\n${slideIndexedText}`,
        },
      ]);
    }
  );

  const deckTitle = batchResults.find((r) => r.deckTitle)?.deckTitle ?? null;
  const mergedRawClaims = batchResults.flatMap((r) => r.rawClaims);

  return {
    fileName,
    fileType: "pptx",
    slideCount,
    deckTitle,
    claims: deduplicateAndSortClaims(mergedRawClaims),
  };
}

/**
 * Parses a .pdf or .pptx QBR deck and uses Gemini (gemini-3.5-flash-lite with
 * MINIMAL thinking, temperature 0, seed 42) to extract deterministic metric claims.
 */
export async function extractClaimsFromDeck({
  buffer,
  fileName,
  mimeType,
}: DeckInput): Promise<DeckExtractionResult> {
  const fileType = detectDeckFileType(fileName, mimeType);

  if (fileType === "pptx") {
    const slides = await parsePptxSlides(buffer);
    return extractClaimsFromSlides({
      slides,
      fileName,
      totalSlideCount: slides.length,
    });
  }

  const ai = new GoogleGenAI({ apiKey: getGeminiApiKey() });
  const { deckTitle, rawClaims } = await runGeminiExtraction(ai, [
    {
      inlineData: {
        mimeType: "application/pdf",
        data: buffer.toString("base64"),
      },
    },
    {
      text: EXTRACTION_PROMPT,
    },
  ]);

  return {
    fileName,
    fileType: "pdf",
    slideCount: null,
    deckTitle,
    claims: deduplicateAndSortClaims(rawClaims),
  };
}
