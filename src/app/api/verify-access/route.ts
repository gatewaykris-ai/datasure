import { NextResponse } from "next/server";
import { normalizeGa4PropertyId } from "@/lib/audit-engine";

export type ConnectionCheckStatus = "connected" | "expired" | "error";

export interface ConnectionCheckResult {
  ok: boolean;
  status: ConnectionCheckStatus;
  message: string;
  permissionLevel?: string;
}

async function checkGa4Access(
  propertyId: string,
  accessToken: string
): Promise<ConnectionCheckResult> {
  const cleanId = normalizeGa4PropertyId(propertyId);
  const endpoint = `https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(
    cleanId
  )}:runReport`;

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        dateRanges: [{ startDate: "yesterday", endDate: "yesterday" }],
        metrics: [{ name: "sessions" }],
        limit: 1,
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (response.status === 200) {
      return {
        ok: true,
        status: "connected",
        message: "GA4 Connected (Viewer access verified)",
      };
    }

    if (response.status === 401) {
      return {
        ok: false,
        status: "expired",
        message: "Session expired — Sign in with Google again",
      };
    }

    if (response.status === 403) {
      return {
        ok: false,
        status: "error",
        message: "No Viewer access to this GA4 Property ID",
      };
    }

    if (response.status === 400 || response.status === 404) {
      return {
        ok: false,
        status: "error",
        message: "Invalid GA4 Property ID",
      };
    }

    return {
      ok: false,
      status: "error",
      message: `GA4 check failed (HTTP ${response.status})`,
    };
  } catch (error) {
    return {
      ok: false,
      status: "error",
      message:
        error instanceof Error
          ? `GA4 network error: ${error.message}`
          : "GA4 network error",
    };
  }
}

async function checkGscAccess(
  siteUrl: string,
  accessToken: string
): Promise<ConnectionCheckResult> {
  const cleanSiteUrl = siteUrl.trim();
  const endpoint = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(
    cleanSiteUrl
  )}`;

  try {
    const response = await fetch(endpoint, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      signal: AbortSignal.timeout(10000),
    });

    if (response.status === 200) {
      let permissionLevel: string | undefined;
      try {
        const data = (await response.json()) as { permissionLevel?: string };
        permissionLevel = data.permissionLevel;
      } catch {
        // Ignore JSON parse issues if body is empty
      }

      return {
        ok: true,
        status: "connected",
        message: "GSC Connected (Site verified)",
        permissionLevel,
      };
    }

    if (response.status === 401) {
      return {
        ok: false,
        status: "expired",
        message: "Session expired — Sign in with Google again",
      };
    }

    if (response.status === 403 || response.status === 404) {
      return {
        ok: false,
        status: "error",
        message: "No access or URL format mismatch (use sc-domain: or https://)",
      };
    }

    return {
      ok: false,
      status: "error",
      message: `GSC check failed (HTTP ${response.status})`,
    };
  } catch (error) {
    return {
      ok: false,
      status: "error",
      message:
        error instanceof Error
          ? `GSC network error: ${error.message}`
          : "GSC network error",
    };
  }
}

export async function POST(request: Request) {
  try {
    let body: {
      ga4PropertyId?: string;
      gscSiteUrl?: string;
      googleAccessToken?: string;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body." },
        { status: 400 }
      );
    }

    const ga4PropertyId = normalizeGa4PropertyId(body.ga4PropertyId ?? "");
    const gscSiteUrl = (body.gscSiteUrl ?? "").trim();
    const googleAccessToken = (body.googleAccessToken ?? "").trim();

    if (!googleAccessToken) {
      return NextResponse.json(
        {
          error: "Sign in with Google first to verify GA4 & GSC access.",
        },
        { status: 401 }
      );
    }

    if (!ga4PropertyId && !gscSiteUrl) {
      return NextResponse.json(
        {
          error:
            "Please enter a GA4 Property ID or a Search Console Site URL before testing.",
        },
        { status: 400 }
      );
    }

    const [ga4Result, gscResult] = await Promise.all([
      ga4PropertyId
        ? checkGa4Access(ga4PropertyId, googleAccessToken)
        : Promise.resolve(null),
      gscSiteUrl
        ? checkGscAccess(gscSiteUrl, googleAccessToken)
        : Promise.resolve(null),
    ]);

    return NextResponse.json(
      {
        ga4: ga4Result,
        gsc: gscResult,
      },
      { status: 200 }
    );
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Unexpected error while verifying GA4/GSC access.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
