import { NextResponse } from "next/server";
import { Schema, Type } from "@google/genai";
import { generateGeminiJsonWithRetry } from "@/lib/deck-extractor";

const SUMMARY_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    highlights: {
      type: Type.ARRAY,
      description: "Exactly 3 concise executive bullet points.",
      items: {
        type: Type.STRING,
      },
    },
  },
  required: ["highlights"],
};

const SUMMARY_PROMPT = `You are an executive SEO & digital analytics strategist summarizing live client performance metrics.
Write EXACTLY 3 concise, executive-friendly bullet points (maximum ~25 words each) based ONLY on the JSON metrics provided below.

Required 3 bullets (start each with a short bold lead-in phrase like "**Top Win:** ", "**Search & Authority:** ", "**Focus Area:** "):
1. Top Win: Highlight the strongest positive movement across GA4 traffic, GSC clicks/impressions, or keyword rankings.
2. Search & Authority Snapshot: Summarize Branded vs. Non-Branded balance, CTR/position shift, or Authority/Page Speed highlights (whichever has the clearest signal).
3. Focus Area: Call out one constructive metric to watch or improve next period (e.g., a dip in clicks, mobile page speed, or engagement rate).

STRICT GROUNDING RULES:
- Use ONLY the numbers provided in the JSON payload. Never invent, estimate, or extrapolate any metric or percentage.
- If previous period data is null or missing for a metric, describe the current figure cleanly without inventing a % change.
- For GSC Average Position, a LOWER number is an improvement (e.g. 14.2 -> 11.8 is an improvement).`;

export async function POST(request: Request) {
  try {
    let body: {
      clientName?: string;
      currentRangeLabel?: string;
      previousRangeLabel?: string;
      ga4?: Record<string, unknown> | null;
      gsc?: Record<string, unknown> | null;
      sheet?: Record<string, unknown> | null;
      previous?: {
        ga4?: Record<string, unknown> | null;
        gsc?: Record<string, unknown> | null;
        sheet?: Record<string, unknown> | null;
      } | null;
    };

    try {
      body = (await request.json()) as typeof body;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body." },
        { status: 400 }
      );
    }

    if (!body.ga4 && !body.gsc && !body.sheet) {
      return NextResponse.json(
        { error: "At least one metric source (ga4, gsc, or sheet) is required." },
        { status: 400 }
      );
    }

    const compactPayload = {
      clientName: body.clientName ?? "Client",
      currentPeriod: body.currentRangeLabel ?? "Current period",
      previousPeriod: body.previousRangeLabel ?? "Previous period",
      current: {
        ...(body.ga4 ? { ga4: body.ga4 } : {}),
        ...(body.gsc ? { gsc: body.gsc } : {}),
        ...(body.sheet ? { sheet: body.sheet } : {}),
      },
      previous: {
        ...(body.previous?.ga4 ? { ga4: body.previous.ga4 } : {}),
        ...(body.previous?.gsc ? { gsc: body.previous.gsc } : {}),
        ...(body.previous?.sheet ? { sheet: body.previous.sheet } : {}),
      },
    };

    const rawJson = await generateGeminiJsonWithRetry({
      contents: [
        {
          role: "user",
          parts: [
            {
              text: `${SUMMARY_PROMPT}\n\nMETRICS JSON:\n${JSON.stringify(
                compactPayload
              )}`,
            },
          ],
        },
      ],
      responseSchema: SUMMARY_RESPONSE_SCHEMA,
      maxOutputTokens: 300,
    });

    const parsed = JSON.parse(rawJson) as { highlights?: unknown };
    const highlights = Array.isArray(parsed.highlights)
      ? parsed.highlights
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim())
          .filter(Boolean)
          .slice(0, 3)
      : [];

    if (highlights.length === 0) {
      return NextResponse.json(
        { error: "Gemini returned no performance highlights." },
        { status: 500 }
      );
    }

    return NextResponse.json({ highlights }, { status: 200 });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to generate AI performance highlights.";
    const statusCode = message.includes("HTTP 429")
      ? 429
      : message.includes("HTTP 503")
      ? 503
      : 500;
    return NextResponse.json({ error: message }, { status: statusCode });
  }
}
