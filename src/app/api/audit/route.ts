import { NextResponse } from "next/server";
import {
  AuditReport,
  deduplicateAuditedClaims,
  generateGroundedNarrative,
  normalizeGa4PropertyId,
  summarizeAuditClaims,
  verifyClaimsLive,
  verifyClaimsWithScoopshopMock,
} from "@/lib/audit-engine";
import {
  DeckExtractionResult,
  ParsedSlide,
  extractClaimsFromDeck,
  extractClaimsFromSlides,
} from "@/lib/deck-extractor";
import { validateBrandRegex } from "@/lib/brand-regex";

export const maxDuration = 60;

function parseTolerancePercent(raw: FormDataEntryValue | null): number {
  if (typeof raw !== "string" || raw.trim() === "") {
    return 2;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return 2;
  }
  return Math.min(parsed, 100);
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

function parseOverrideDateRange(formData: FormData): {
  startDate: string;
  endDate: string;
} | null {
  const rawStart = String(formData.get("overrideStartDate") ?? "").trim();
  const rawEnd = String(formData.get("overrideEndDate") ?? "").trim();

  if (!rawStart && !rawEnd) {
    return null;
  }

  if (!rawStart || !rawEnd) {
    throw new Error(
      "Both overrideStartDate and overrideEndDate (YYYY-MM-DD) must be provided together."
    );
  }

  if (!isValidIsoDate(rawStart) || !isValidIsoDate(rawEnd)) {
    throw new Error(
      "Invalid override date format. Please use valid YYYY-MM-DD dates."
    );
  }

  if (rawStart > rawEnd) {
    throw new Error("Start Date must be on or before End Date.");
  }

  return { startDate: rawStart, endDate: rawEnd };
}

function parseSlidesJsonPayload(
  rawSlidesJson: string
): ParsedSlide[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawSlidesJson);
  } catch {
    throw new Error("Invalid slidesJson payload.");
  }

  if (!Array.isArray(parsed)) {
    throw new Error("slidesJson must be an array of slides.");
  }

  return parsed
    .filter(
      (item): item is { slideNumber?: unknown; text?: unknown } =>
        Boolean(item && typeof item === "object")
    )
    .map((item, idx) => ({
      slideNumber:
        typeof item.slideNumber === "number" && Number.isFinite(item.slideNumber)
          ? Math.max(1, Math.round(item.slideNumber))
          : idx + 1,
      text: typeof item.text === "string" ? item.text : "",
    }));
}

export async function POST(request: Request) {
  try {
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return NextResponse.json(
        { error: "Invalid multipart/form-data request." },
        { status: 400 }
      );
    }

    const useSampleData = String(formData.get("useSampleData") ?? "false") === "true";
    const ga4PropertyId = normalizeGa4PropertyId(
      String(formData.get("ga4PropertyId") ?? "")
    );
    const gscSiteUrl = String(formData.get("gscSiteUrl") ?? "").trim();
    const clientName = String(formData.get("clientName") ?? "").trim();
    const sheetTabName = String(formData.get("sheetTabName") ?? "").trim();
    const brandRegex = String(formData.get("brandRegex") ?? "").trim();
    const googleAccessToken = String(formData.get("googleAccessToken") ?? "").trim();
    const tolerancePercent = parseTolerancePercent(formData.get("tolerancePercent"));
    const dateOverride = useSampleData ? null : parseOverrideDateRange(formData);

    if (!useSampleData && brandRegex) {
      const regexCheck = validateBrandRegex(brandRegex);
      if (!regexCheck.valid) {
        return NextResponse.json(
          {
            error: `Invalid Brand Regex: ${
              regexCheck.error ?? "Malformed regular expression."
            }`,
          },
          { status: 400 }
        );
      }
    }

    const slidesJsonEntry = formData.get("slidesJson");
    const hasSlidesJson =
      typeof slidesJsonEntry === "string" && slidesJsonEntry.trim().length > 0;
    const deckEntry = formData.get("deck");
    const hasDeckFile = deckEntry instanceof File && deckEntry.size > 0;

    if (!hasSlidesJson && !hasDeckFile) {
      return NextResponse.json(
        { error: "Please upload a .pdf or .pptx QBR deck before running Fact Check." },
        { status: 400 }
      );
    }

    if (!useSampleData) {
      if (!ga4PropertyId && !gscSiteUrl) {
        return NextResponse.json(
          {
            error:
              "Please enter at least a GA4 Property ID or a Google Search Console Site URL (or use Demo Mode).",
          },
          { status: 400 }
        );
      }

      if (!googleAccessToken) {
        return NextResponse.json(
          {
            error:
              "Please sign in with Google first so we can verify metrics against your GA4 and Search Console accounts (or switch to Demo Mode).",
          },
          { status: 401 }
        );
      }
    }

    let extraction: DeckExtractionResult;

    if (hasSlidesJson) {
      const slides = parseSlidesJsonPayload(slidesJsonEntry);
      const deckFileName =
        String(formData.get("deckFileName") ?? "").trim() || "presentation.pptx";
      const rawSlideCount = Number(formData.get("slideCount"));
      const totalSlideCount =
        Number.isFinite(rawSlideCount) && rawSlideCount > 0
          ? Math.round(rawSlideCount)
          : slides.length;

      extraction = await extractClaimsFromSlides({
        slides,
        fileName: deckFileName,
        totalSlideCount,
      });
    } else {
      const file = deckEntry as File;
      const arrayBuffer = await file.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);

      extraction = await extractClaimsFromDeck({
        buffer,
        fileName: file.name,
        mimeType: file.type,
      });
    }

    const effectiveGa4Id = ga4PropertyId || (useSampleData ? "482910563" : "");
    const effectiveGscUrl = gscSiteUrl || (useSampleData ? "sc-domain:scoopshop.com" : "");

    const claimsToVerify =
      !useSampleData && dateOverride
        ? extraction.claims.map((claim) => {
            const hasSupportedMetric = claim.metricType !== "unsupported_metric";
            const hasNumericValue = claim.claimedValue !== null;
            const canVerify = hasSupportedMetric && hasNumericValue;
            return {
              ...claim,
              startDate: dateOverride.startDate,
              endDate: dateOverride.endDate,
              dateRangeText: `${dateOverride.startDate} to ${dateOverride.endDate} (selected range)`,
              isVerifiable: canVerify,
              unverifiableReason: canVerify
                ? null
                : claim.unverifiableReason ??
                  "Metric is unsupported or lacks a numeric value.",
            };
          })
        : extraction.claims;

    const rawAuditedClaims = useSampleData
      ? verifyClaimsWithScoopshopMock(claimsToVerify, {
          ga4PropertyId: effectiveGa4Id,
          gscSiteUrl: effectiveGscUrl,
          tolerancePercent,
          googleAccessToken: "sample-demo-mode",
        })
      : await verifyClaimsLive(claimsToVerify, {
          ga4PropertyId: effectiveGa4Id,
          gscSiteUrl: effectiveGscUrl,
          tolerancePercent,
          googleAccessToken,
          clientName,
          brandRegex,
          sheetTabName: sheetTabName || clientName,
        });

    const auditedClaims = deduplicateAuditedClaims(rawAuditedClaims);

    const summary = summarizeAuditClaims(auditedClaims, tolerancePercent);
    const narrative = await generateGroundedNarrative(
      auditedClaims,
      summary,
      extraction.fileName
    );

    const report: AuditReport = {
      createdAt: new Date().toISOString(),
      mode: useSampleData ? "sample" : "live",
      ...(clientName ? { clientName } : useSampleData ? { clientName: "Scoopshop" } : {}),
      deckFileName: extraction.fileName,
      deckTitle: extraction.deckTitle,
      fileType: extraction.fileType,
      slideCount: extraction.slideCount,
      ga4PropertyId: effectiveGa4Id,
      gscSiteUrl: effectiveGscUrl,
      tolerancePercent,
      summary,
      narrative,
      claims: auditedClaims,
    };

    return NextResponse.json(report, { status: 200 });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "An unexpected error occurred while auditing the QBR deck.";

    const isClientInputError =
      message.includes("Legacy .ppt") ||
      message.includes("Unsupported file type") ||
      message.includes("No readable text") ||
      message.includes("slidesJson") ||
      message.includes("overrideStartDate") ||
      message.includes("Invalid override date") ||
      message.includes("Start Date must be on or before End Date");

    const statusCode = isClientInputError
      ? 400
      : message.includes("HTTP 429")
      ? 429
      : message.includes("HTTP 503")
      ? 503
      : 500;

    return NextResponse.json({ error: message }, { status: statusCode });
  }
}
